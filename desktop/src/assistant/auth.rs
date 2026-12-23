use super::{
    AUTHORIZE, CANCELLED, CONNECT, GRANT, ISSUER, NETWORK, RESOURCE, TOKEN,
    callback::Attempt,
    client, error_code, identity, now, read, trusted,
    vault::{MAX_ACCOUNTS, Profile, Session, Vault},
};
use crate::Cmd;
use reqwest::{Client, StatusCode};
use serde::Deserialize;
use std::time::Duration;
use tauri::WebviewWindow;
use tauri_plugin_opener::OpenerExt;
use tokio_util::sync::CancellationToken;
use url::Url;
use uuid::Uuid;
use zeroize::ZeroizeOnDrop;

const DISCOVERY: &str = "https://auth.openai.com/.well-known/openid-configuration";
const JWKS: &str = "https://auth.openai.com/.well-known/jwks.json";
const AUTH_ERROR: &str = "ChatGPT could not complete this sign-in. Please try again.";
const CONF_ERROR: &str = "Could not verify the OpenAI sign-in service. Try again later.";
const RENEW_ERROR: &str = "Could not renew your ChatGPT session. Try again later.";
const NO_PROFILE: &str =
    "This ChatGPT account is no longer available. Open settings to choose another.";

#[derive(Deserialize)]
struct Discovery {
    issuer: String,
    authorization_endpoint: String,
    token_endpoint: String,
    jwks_uri: String,
    revocation_endpoint: Option<String>,
}

impl Discovery {
    fn verify(&self) -> Cmd<()> {
        if self.issuer != ISSUER
            || self.authorization_endpoint != AUTHORIZE
            || self.token_endpoint != TOKEN
            || self.jwks_uri != JWKS
        {
            return Err(CONF_ERROR.into());
        }
        Ok(())
    }

    fn revocation(&self) -> Cmd<Url> {
        self.verify()?;
        let url = Url::parse(self.revocation_endpoint.as_deref().ok_or(CONF_ERROR)?)
            .map_err(|_| CONF_ERROR)?;
        if url.origin().ascii_serialization() != ISSUER
            || !url.username().is_empty()
            || url.password().is_some()
            || url.query().is_some()
            || url.fragment().is_some()
            || url.path() == "/"
        {
            return Err(CONF_ERROR.into());
        }
        Ok(url)
    }
}

async fn metadata<T: serde::de::DeserializeOwned>(http: &Client, url: &str) -> Cmd<T> {
    let reply = http
        .get(url)
        .timeout(Duration::from_secs(8))
        .send()
        .await
        .map_err(|_| NETWORK)?;
    if reply.status() != StatusCode::OK {
        return Err(CONF_ERROR.into());
    }
    serde_json::from_slice(&read(reply, 1024 * 1024).await?).map_err(|_| CONF_ERROR.into())
}

#[derive(Deserialize, ZeroizeOnDrop)]
struct Tokens {
    access_token: Option<String>,
    refresh_token: Option<String>,
    id_token: Option<String>,
    token_type: Option<String>,
    scope: Option<String>,
    expires_in: u64,
    #[zeroize(skip)]
    earliest_refresh_at: Option<serde_json::Value>,
}

impl Tokens {
    fn into_session(mut self, previous: Option<&Session>, time: u64) -> Cmd<Session> {
        // Initial grants must explicitly include plan use. RFC 6749 permits
        // omitting unchanged scopes on refresh, but never invent a new grant.
        let scopes = self
            .scope
            .take()
            .or_else(|| previous.map(|s| s.scopes.clone()))
            .unwrap_or_default();
        let direct = scopes
            .split_ascii_whitespace()
            .any(|s| s == "chatgpt.tokens.use.direct");
        let access = self.access_token.as_deref().unwrap_or_default();
        let refresh = self.refresh_token.as_deref().unwrap_or_default();
        if self.expires_in == 0
            || self.expires_in > 86400
            || (direct && access.is_empty())
            || (!access.is_empty()
                && !self
                    .token_type
                    .as_deref()
                    .is_some_and(|t| t.eq_ignore_ascii_case("bearer")))
            || (previous.is_some() && refresh.is_empty())
        {
            return Err(if previous.is_some() {
                RENEW_ERROR
            } else {
                AUTH_ERROR
            }
            .into());
        }
        // Keep only the identity token verified during browser authorization.
        // Refresh can rotate access and refresh tokens, never the active identity.
        let identity = match previous {
            Some(original) => original.identity.clone(),
            None => self.id_token.take().ok_or(AUTH_ERROR)?,
        };
        let earliest_refresh = self
            .earliest_refresh_at
            .as_ref()
            .and_then(|value| value.as_u64().or_else(|| value.as_str()?.parse().ok()))
            .unwrap_or_default();
        Ok(Session {
            access: self.access_token.take().unwrap_or_default(),
            refresh: self.refresh_token.take().unwrap_or_default(),
            identity,
            scopes,
            expires: time.saturating_add(self.expires_in),
            renewable_until: time.saturating_add(30 * 24 * 60 * 60),
            earliest_refresh,
        })
    }
}

fn terminal(code: &str) -> bool {
    matches!(
        code,
        "invalid_grant"
            | "invalid_refresh_token"
            | "token_expired"
            | "refresh_token_expired"
            | "refresh_token_invalidated"
            | "refresh_token_reused"
    )
}

// None is reserved for a confirmed unusable grant. Network failures and
// temporary server errors never erase a saved profile.
async fn exchange(http: &Client, fields: &[(&str, &str)], refresh: bool) -> Cmd<Option<Tokens>> {
    let reply = http
        .post(TOKEN)
        .form(fields)
        .send()
        .await
        .map_err(|_| NETWORK)?;
    let status = reply.status();
    let raw = read(reply, 256 * 1024).await?;
    if status == StatusCode::OK {
        return serde_json::from_slice(&raw)
            .map(Some)
            .map_err(|_| AUTH_ERROR.into());
    }
    let error = serde_json::from_slice(&raw).unwrap_or_default();
    if status.is_client_error() && terminal(error_code(&error)) {
        return Ok(None);
    }
    Err(if refresh { RENEW_ERROR } else { AUTH_ERROR }.into())
}

pub(super) async fn connect(
    window: &WebviewWindow,
    vault: &mut Vault,
    requested: Option<&str>,
    cancel: &CancellationToken,
) -> Cmd<()> {
    let existing = match requested {
        Some("new") => None,
        Some(id) => Some(vault.accounts.lookup(Some(id)).ok_or(NO_PROFILE)?),
        None => vault.accounts.lookup(None),
    };
    let mut reconsent = false;
    let known = if let Some(index) = existing {
        let profile = &vault.accounts.profiles[index];
        if let Some(session) = profile.session.as_ref().filter(|s| s.connected(now())) {
            let switching = vault.accounts.selected.as_deref() != Some(&profile.id);
            if switching || session.sharing(now()) {
                if switching {
                    vault.accounts.selected = Some(profile.id.clone());
                    vault.save().await?;
                }
                return Ok(());
            }
            reconsent = true;
        }
        Some(profile.client.clone())
    } else {
        if vault.accounts.profiles.len() >= MAX_ACCOUNTS {
            return Err("Choose one of your saved ChatGPT accounts.".into());
        }
        vault.accounts.pending.clone()
    };
    let http = client()?;
    let info = tokio::select! {
        biased;
        _=cancel.cancelled()=>return Err(CANCELLED.into()),
        result=metadata::<Discovery>(&http,DISCOVERY)=>result?,
    };
    info.verify()?;
    let (attempt, listener) = Attempt::listen(known).await?;
    let url = attempt.authorize(vault.host, reconsent)?;
    trusted(window)?;
    if cancel.is_cancelled() {
        return Err(CANCELLED.into());
    }
    window
        .opener()
        .open_url(url.as_str(), None::<String>)
        .map_err(|_| "Could not open your browser for ChatGPT sign-in.")?;
    let grant = tokio::select! {
        biased;
        _=cancel.cancelled()=>return Err(CANCELLED.into()),
        result=attempt.receive(listener)=>result?,
    };
    if existing.is_none() {
        if vault
            .accounts
            .profiles
            .iter()
            .any(|p| p.client == grant.client)
        {
            return Err("Choose the matching saved ChatGPT account in settings.".into());
        }
        // Keep the issued client even if the single-use browser code expires.
        vault.accounts.pending = Some(grant.client.clone());
        vault.save().await?;
    }
    let fields = [
        ("grant_type", "authorization_code"),
        ("client_id", grant.client.as_str()),
        ("code", grant.code.as_str()),
        ("code_verifier", attempt.verifier.as_str()),
        ("redirect_uri", attempt.redirect.as_str()),
        ("resource", RESOURCE),
    ];
    let tokens = tokio::select! {
        biased;
        _=cancel.cancelled()=>return Err(CANCELLED.into()),
        result=exchange(&http,&fields,false)=>result?.ok_or(AUTH_ERROR)?,
    };
    let keys = tokio::select! {
        biased;
        _=cancel.cancelled()=>return Err(CANCELLED.into()),
        result=metadata::<identity::Keys>(&http,JWKS)=>result?,
    };
    let expected = existing.map(|i| vault.accounts.profiles[i].subject.as_str());
    let identity = identity::verified(
        &keys,
        tokens.id_token.as_deref().ok_or(AUTH_ERROR)?,
        &grant.client,
        &attempt.nonce,
        expected,
        now(),
    )?;
    let session = Some(tokens.into_session(None, now())?);
    if let Some(i) = existing {
        let profile = &mut vault.accounts.profiles[i];
        profile.session = session;
        vault.accounts.selected = Some(profile.id.clone());
    } else {
        let id = Uuid::new_v4().simple().to_string();
        let mut nickname = identity.label;
        if vault
            .accounts
            .profiles
            .iter()
            .any(|p| p.nickname == nickname)
        {
            nickname = format!("{} · {}", nickname, vault.accounts.profiles.len() + 1);
        }
        vault.accounts.profiles.push(Profile {
            id: id.clone(),
            client: grant.client,
            subject: identity.subject,
            nickname,
            session,
        });
        vault.accounts.selected = Some(id);
        vault.accounts.pending = None;
    }
    vault.save().await
}

pub(super) async fn access<'a>(http: &Client, vault: &'a mut Vault, index: usize) -> Cmd<&'a str> {
    let profile = &vault.accounts.profiles[index];
    let session = profile.session.as_ref().ok_or(CONNECT)?;
    let time = now();
    if !session.connected(time) {
        return Err(CONNECT.into());
    }
    if !session.sharing(time) {
        return Err(GRANT.into());
    }
    if session.expires <= time.saturating_add(60)
        && time >= session.earliest_refresh
        && time < session.renewable_until
        && !session.refresh.is_empty()
    {
        let fields = [
            ("grant_type", "refresh_token"),
            ("client_id", profile.client.as_str()),
            ("refresh_token", session.refresh.as_str()),
            ("resource", RESOURCE),
        ];
        let fresh = exchange(http, &fields, true)
            .await?
            .map(|t| t.into_session(Some(session), now()))
            .transpose()?;
        vault.accounts.profiles[index].session = fresh;
        vault.save().await?;
    }
    let active = vault.accounts.profiles[index]
        .session
        .as_ref()
        .ok_or(CONNECT)?;
    if active.expires <= now() {
        return Err(RENEW_ERROR.into());
    }
    if !active.sharing(now()) {
        return Err(GRANT.into());
    }
    Ok(&active.access)
}

async fn revoke(profile: &Profile, session: &Session) -> Cmd<bool> {
    if session.refresh.is_empty() {
        return Ok(false);
    }
    let http = client()?;
    let info = metadata::<Discovery>(&http, DISCOVERY).await?;
    let endpoint = info.revocation()?;
    let fields = [
        ("token", session.refresh.as_str()),
        ("token_type_hint", "refresh_token"),
        ("client_id", profile.client.as_str()),
    ];
    for attempt in 0..2 {
        let result = http
            .post(endpoint.clone())
            .timeout(Duration::from_secs(5))
            .form(&fields)
            .send()
            .await;
        match result {
            Ok(reply) if reply.status() == StatusCode::OK => return Ok(true),
            Ok(reply) if !reply.status().is_server_error() => return Ok(false),
            _ if attempt == 0 => tokio::time::sleep(Duration::from_millis(450)).await,
            _ => return Ok(false),
        }
    }
    Ok(false)
}

pub(super) async fn disconnect(vault: &mut Vault) -> Cmd<()> {
    let Some(index) = vault.accounts.lookup(None) else {
        return Ok(());
    };
    let profile = &vault.accounts.profiles[index];
    let Some(session) = &profile.session else {
        return Ok(());
    };
    let confirmed = revoke(profile, session).await.unwrap_or(false);
    vault.accounts.profiles[index].session = None;
    vault.save().await?;
    if !confirmed {
        return Err("Signed out on this device. Remote sign-out was not confirmed. Disconnect Stillcut in ChatGPT settings.".into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn refresh_replaces_tokens_and_checks_new_or_retained_grants() {
        let first: Tokens = serde_json::from_value(serde_json::json!({
            "access_token":"one","refresh_token":"rotate","id_token":"original",
            "scope":"chatgpt.tokens.use.direct openid","token_type":"Bearer","expires_in":3600
        }))
        .unwrap();
        let session = first.into_session(None, 100).unwrap();
        assert!(session.sharing(3701));
        assert!(!session.sharing(100 + 30 * 24 * 3600));
        let next = serde_json::json!({
            "access_token":"two","refresh_token":"rotated","id_token":"unverified",
            "token_type":"bearer","expires_in":3600
        });
        let renewed: Tokens = serde_json::from_value(next.clone()).unwrap();
        let updated = renewed.into_session(Some(&session), 3700).unwrap();
        assert!(updated.sharing(3700));
        assert_eq!(updated.access, "two");
        assert_eq!(updated.refresh, "rotated");
        assert_eq!(updated.identity, "original");
        let mut limited: Tokens = serde_json::from_value(next).unwrap();
        limited.scope = Some("openid".into());
        let updated = limited.into_session(Some(&session), 3700).unwrap();
        assert!(updated.connected(3710) && !updated.sharing(3710));
        assert!(terminal("refresh_token_reused"));
        assert!(!terminal("temporarily_unavailable"));
    }

    #[test]
    fn revocation_is_pinned_to_the_discovered_issuer() {
        let mut provider = Discovery {
            issuer: ISSUER.into(),
            authorization_endpoint: AUTHORIZE.into(),
            token_endpoint: TOKEN.into(),
            jwks_uri: JWKS.into(),
            revocation_endpoint: Some(format!("{ISSUER}/api/accounts/oauth/revoke")),
        };
        assert!(provider.revocation().is_ok());
        for url in [
            "https://auth.openai.com.other.invalid/",
            "http://auth.openai.com/revoke",
            "https://elsewhere@auth.openai.com/revoke",
        ] {
            provider.revocation_endpoint = Some(url.into());
            assert!(provider.revocation().is_err());
        }
    }
}
