//! Single-use loopback authorization. Ignore unrelated traffic and requests
//! without this attempt's state. Never reflect a URL or token into the page.
use crate::Cmd;
use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use ring::digest::{SHA256, digest};
use std::time::Duration;
use subtle::ConstantTimeEq;
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
    time::timeout,
};
use url::Url;
use uuid::Uuid;
use zeroize::Zeroizing;

const PATH: &str = "/auth/callback";
const DYNAMIC: &str = "dynamic_agent_client";
const CALLBACK_ERROR: &str = "ChatGPT could not complete this sign-in. Please try again.";
const DENIED: &str = "ChatGPT sign-in was cancelled.";
const LISTENER_ERROR: &str = "Stillcut could not start a local sign-in listener. Try again.";
const SCOPES: &str =
    "openid profile email offline_access resource.invoke chatgpt.tokens.use.direct";

pub(super) struct Attempt {
    authority: String,
    pub redirect: String,
    state: String,
    pub nonce: String,
    pub verifier: Zeroizing<String>,
    client: Option<String>,
}

pub(super) struct Grant {
    pub client: String,
    pub code: Zeroizing<String>,
}

fn random() -> Cmd<String> {
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes).map_err(|_| CALLBACK_ERROR)?;
    Ok(URL_SAFE_NO_PAD.encode(bytes))
}

impl Attempt {
    pub async fn listen(client: Option<String>) -> Cmd<(Self, TcpListener)> {
        let listener = TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, 0))
            .await
            .map_err(|_| LISTENER_ERROR)?;
        let port = listener.local_addr().map_err(|_| LISTENER_ERROR)?.port();
        Ok((Self::new(port, client)?, listener))
    }

    fn new(port: u16, client: Option<String>) -> Cmd<Self> {
        let authority = format!("127.0.0.1:{port}");
        Ok(Self {
            redirect: format!("http://{authority}{PATH}"),
            authority,
            state: random()?,
            nonce: random()?,
            verifier: Zeroizing::new(random()?),
            client,
        })
    }

    pub fn authorize(&self, host: Uuid, reconsent: bool) -> Cmd<Url> {
        let mut url = Url::parse(super::AUTHORIZE).map_err(|_| CALLBACK_ERROR)?;
        let challenge = URL_SAFE_NO_PAD.encode(digest(&SHA256, self.verifier.as_bytes()));
        {
            let mut query = url.query_pairs_mut();
            query
                .append_pair("response_type", "code")
                .append_pair("client_id", self.client.as_deref().unwrap_or(DYNAMIC))
                .append_pair("ext_agent_host_id", &host.urn().to_string())
                .append_pair("redirect_uri", &self.redirect)
                .append_pair("scope", SCOPES)
                .append_pair("resource", super::RESOURCE)
                .append_pair("state", &self.state)
                .append_pair("nonce", &self.nonce)
                .append_pair("code_challenge_method", "S256")
                .append_pair("code_challenge", &challenge);
            if self.client.is_none() {
                query.append_pair("agent_name_hint", "Stillcut");
            } else if reconsent {
                query.append_pair("prompt", "consent");
            }
        }
        Ok(url)
    }

    pub async fn receive(&self, listener: TcpListener) -> Cmd<Grant> {
        let wait = async {
            loop {
                let (stream, peer) = listener.accept().await.map_err(|_| LISTENER_ERROR)?;
                if peer.ip().is_loopback()
                    && let Ok(Some(outcome)) =
                        timeout(Duration::from_secs(3), self.visit(stream)).await
                {
                    return outcome;
                }
            }
        };
        timeout(Duration::from_secs(240), wait)
            .await
            .map_err(|_| "ChatGPT sign-in timed out. Try again.")?
    }

    async fn visit(&self, mut stream: TcpStream) -> Option<Cmd<Grant>> {
        let mut raw = Zeroizing::new(vec![0u8; 16 * 1024]);
        let mut n = 0;
        let result = loop {
            let size = stream.read(&mut raw[n..]).await.ok()?;
            if size == 0 {
                return None;
            }
            n += size;
            let mut headers = [httparse::EMPTY_HEADER; 48];
            let mut request = httparse::Request::new(&mut headers);
            if request.parse(&raw[..n]).ok()?.is_complete() {
                let mut hosts = request
                    .headers
                    .iter()
                    .filter(|h| h.name.eq_ignore_ascii_case("host"));
                if request.method != Some("GET")
                    || hosts.next()?.value != self.authority.as_bytes()
                    || hosts.next().is_some()
                {
                    break None;
                }
                break self.resolve(request.path?);
            }
        };
        let (status, body) = match &result {
            Some(Ok(_)) => (
                "200 OK",
                "Return to Stillcut to finish connecting your ChatGPT account. You can close this tab.",
            ),
            Some(Err(_)) => (
                "400 Bad Request",
                "Sign-in could not be completed. Return to Stillcut and try again.",
            ),
            None => ("404 Not Found", "This link is invalid or expired."),
        };
        let reply = format!(
            "HTTP/1.1 {status}\r\nConnection: close\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Security-Policy: default-src 'none'; frame-ancestors 'none'\r\nCache-Control: no-store\r\nReferrer-Policy: no-referrer\r\nX-Content-Type-Options: nosniff\r\nContent-Length: {}\r\n\r\n{body}",
            body.len()
        );
        let _ = stream.write_all(reply.as_bytes()).await;
        result
    }

    fn resolve(&self, target: &str) -> Option<Cmd<Grant>> {
        let (path, raw) = target.split_once('?')?;
        if path != PATH || raw.contains('#') {
            return None;
        }
        let (mut state, mut client, mut code, mut error) = (None, None, None, None);
        for (key, value) in url::form_urlencoded::parse(raw.as_bytes()) {
            let slot = match key.as_ref() {
                "state" => &mut state,
                "client_id" => &mut client,
                "code" => &mut code,
                "error" => &mut error,
                _ => continue,
            };
            if slot.replace(value).is_some() {
                return None;
            }
        }
        if !bool::from(state?.as_bytes().ct_eq(self.state.as_bytes())) {
            return None;
        }
        if let Some(error) = error {
            return Some(Err(if error == "access_denied" {
                DENIED
            } else {
                CALLBACK_ERROR
            }
            .into()));
        }
        let issued = client.as_deref().or(self.client.as_deref());
        let valid = issued.filter(|id| {
            !id.is_empty()
                && *id != DYNAMIC
                && id.len() <= 256
                && id
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_' | b'.'))
                && self.client.as_ref().is_none_or(|old| old.as_str() == *id)
        });
        let Some((client, code)) = valid.zip(
            code.filter(|s| !s.is_empty() && s.len() <= 8192 && !s.contains(char::is_control)),
        ) else {
            return Some(Err(CALLBACK_ERROR.into()));
        };
        Some(Ok(Grant {
            client: client.into(),
            code: Zeroizing::new(code.into_owned()),
        }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn new_client_is_transient_and_pkce_stays_local() {
        let mut first = Attempt::new(1989, None).unwrap();
        *first.verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk".into();
        let host = Uuid::new_v4();
        let url = first.authorize(host, false).unwrap();
        assert_eq!(url.origin().ascii_serialization(), super::super::ISSUER);
        let q = url
            .query_pairs()
            .collect::<std::collections::BTreeMap<_, _>>();
        assert_eq!(q["client_id"], DYNAMIC);
        assert_eq!(q["agent_name_hint"], "Stillcut");
        assert_eq!(q["ext_agent_host_id"], host.urn().to_string());
        assert_eq!(q["redirect_uri"], "http://127.0.0.1:1989/auth/callback");
        assert_eq!(
            q["code_challenge"],
            "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"
        );
        assert!(!url.as_str().contains(first.verifier.as_str()));
        for target in [
            "/auth/callback?state=bad&code=x&client_id=oaiapp_123",
            "/?state=bad",
            "/auth/callback?error=access_denied",
            "/auth/callback?state=x&state=y",
        ] {
            assert!(first.resolve(target).is_none());
        }
        let path = format!("/auth/callback?state={}&code=abc", first.state);
        assert!(first.resolve(&path).unwrap().is_err());
        assert!(
            first
                .resolve(&(path.clone() + "&client_id=dynamic_agent_client"))
                .unwrap()
                .is_err()
        );
        let grant = first
            .resolve(&(path.clone() + "&client_id=oaiapp_123"))
            .unwrap()
            .unwrap();
        assert_eq!(grant.client, "oaiapp_123");
        assert!(
            first
                .resolve(&(path + "&client_id=oaiapp_123&error=access_denied"))
                .unwrap()
                .is_err()
        );
        let returning = Attempt::new(1990, Some(grant.client)).unwrap();
        let url = returning.authorize(host, true).unwrap();
        assert!(!url.as_str().contains("agent_name_hint"));
        assert!(url.as_str().contains("prompt=consent"));
        let path = format!("/auth/callback?state={}&code=def", returning.state);
        assert_eq!(
            returning.resolve(&path).unwrap().unwrap().client,
            "oaiapp_123"
        );
        assert!(
            returning
                .resolve(&(path + "&client_id=oaiapp_456"))
                .unwrap()
                .is_err()
        );
    }
}
