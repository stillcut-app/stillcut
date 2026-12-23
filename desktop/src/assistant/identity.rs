//! OpenID Connect identity verification for the public Stillcut client.
//! The token may choose a key ID within OpenAI's JWKS, never a URL or algorithm.
use super::ISSUER;
use crate::Cmd;
use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use ring::signature::{RSA_PKCS1_2048_8192_SHA256, RsaPublicKeyComponents};
use serde::Deserialize;
use subtle::ConstantTimeEq;

const NOT_VERIFIED: &str = "Stillcut could not verify your ChatGPT identity. Please sign in again.";

#[derive(Deserialize)]
pub(super) struct Keys {
    keys: Vec<Key>,
}

#[derive(Deserialize)]
struct Key {
    kid: Option<String>,
    kty: String,
    alg: Option<String>,
    #[serde(rename = "use")]
    usage: Option<String>,
    n: Option<String>,
    e: Option<String>,
}

#[derive(Deserialize)]
struct Header {
    alg: String,
    kid: String,
    crit: Option<serde_json::Value>,
}

#[derive(Deserialize)]
#[serde(untagged)]
enum Audience {
    One(String),
    Multiple(Vec<String>),
}

#[derive(Deserialize)]
struct Claims {
    iss: String,
    sub: String,
    aud: Audience,
    azp: Option<String>,
    iat: u64,
    exp: u64,
    nbf: Option<u64>,
    nonce: String,
    sid: Option<String>,
    name: Option<String>,
    email: Option<String>,
}

pub(super) struct Identity {
    pub subject: String,
    pub label: String,
}

fn decode(input: &str) -> Cmd<Vec<u8>> {
    URL_SAFE_NO_PAD
        .decode(input)
        .map_err(|_| NOT_VERIFIED.into())
}

pub(super) fn verified(
    keys: &Keys,
    token: &str,
    client: &str,
    nonce: &str,
    existing: Option<&str>,
    now: u64,
) -> Cmd<Identity> {
    let (signed, signature) = token.rsplit_once('.').ok_or(NOT_VERIFIED)?;
    let (head, body) = signed.split_once('.').ok_or(NOT_VERIFIED)?;
    let header: Header = serde_json::from_slice(&decode(head)?).map_err(|_| NOT_VERIFIED)?;
    if header.alg != "RS256" || header.kid.trim().is_empty() || header.crit.is_some() {
        return Err(NOT_VERIFIED.into());
    }
    let mut candidates = keys.keys.iter().filter(|k| {
        k.kid.as_ref() == Some(&header.kid)
            && k.kty == "RSA"
            && k.alg.as_deref().is_none_or(|a| a == "RS256")
            && k.usage.as_deref().is_none_or(|u| u == "sig")
    });
    let key = candidates.next().ok_or(NOT_VERIFIED)?;
    if candidates.next().is_some() {
        return Err(NOT_VERIFIED.into());
    }
    let public = RsaPublicKeyComponents {
        n: decode(key.n.as_deref().ok_or(NOT_VERIFIED)?)?,
        e: decode(key.e.as_deref().ok_or(NOT_VERIFIED)?)?,
    };
    public
        .verify(
            &RSA_PKCS1_2048_8192_SHA256,
            signed.as_bytes(),
            &decode(signature)?,
        )
        .map_err(|_| NOT_VERIFIED)?;
    let claims: Claims = serde_json::from_slice(&decode(body)?).map_err(|_| NOT_VERIFIED)?;
    let audience = match claims.aud {
        Audience::One(id) => id == client,
        Audience::Multiple(ids) => {
            ids.iter().any(|id| id == client)
                && (ids.len() == 1 || claims.azp.as_deref() == Some(client))
        }
    };
    if claims.iss != ISSUER
        || !audience
        || claims.azp.as_deref().is_some_and(|id| id != client)
        || claims.exp <= now
        || claims.exp <= claims.iat
        || claims.iat > now.saturating_add(5)
        || claims.nbf.is_some_and(|time| time > now.saturating_add(5))
        || claims.sub.trim().is_empty()
        || claims.sid.is_some_and(|s| s.trim().is_empty())
        || existing.is_some_and(|subject| subject != claims.sub)
        || nonce.is_empty()
        || !bool::from(claims.nonce.as_bytes().ct_eq(nonce.as_bytes()))
    {
        return Err(NOT_VERIFIED.into());
    }
    let label = [claims.email, claims.name]
        .into_iter()
        .flatten()
        .find(|s| !s.trim().is_empty() && !s.contains(char::is_control))
        .map(|s| s.trim().chars().take(128).collect())
        .unwrap_or_else(|| "ChatGPT".to_owned());
    Ok(Identity {
        subject: claims.sub,
        label,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    // Offline synthetic issuer with a throwaway key. The test clock is in 2020.
    const TOKEN: &str = "eyJhbGciOiJSUzI1NiIsImtpZCI6ImZpeHR1cmUiLCJ0eXAiOiJKV1QifQ.eyJpc3MiOiJodHRwczovL2F1dGgub3BlbmFpLmNvbSIsImlhdCI6MTYwMDAwMDAwMCwiZXhwIjoxNjAwMDAxMjAwLCJhdWQiOiJhcHBfZXhhbXBsZSIsIm5vbmNlIjoidGVzdC1ub25jZSIsInN1YiI6InVzZXItZXhhbXBsZSIsImVtYWlsIjoic2FtcGxlQGV4YW1wbGUuaW52YWxpZCIsIm5hbWUiOiJTYW1wbGUifQ.GXRVsMnAjvbb2EBL8p2zCKIvxTPxX-UHRBnCiACCDrSNEC8yg4WyaopXdz21xAUGeMBnHzGiCiJW7czEs21552WNb5D3PBrc_-vepB-ZmlXATESbJl-d_iYaAmY6h1G3OL31YHZ-lnwj1M2HL--Jq8TEuhUprQbh30on0-tJJ_xZTcROfcu_ue6w_ZOVYrk8Vib8LacFkFFRh8rS9K8PbbUbhYpR1sfNkMk6644lwNSNX7RnruAW3tRbBqJkqVBOylNJ5qDYJlsyhWOJ7A7OvOD1AerdN775N-dkZDUju8MKltkIhLlnXt96kNKd39FixFiRlLiElG2WHiNoy9RU8w";
    const MODULUS: &str = "2uOnAAVRFV0RwzHUJAm3SOagTv9xmvzffxho_gXxPnotE-MtlniqYa_AA3xzMQJqSF_b6U2uXqp2DlO5X8sLjJCXRdJh7nLjNRPo5O_oVCZkDumCWGQYE4O9HePnvLqpePffqSXUHyRSgdk-IlLt3fg9wCYgBlR74Fb24-Jcvem-DMsuECMB7JkRPLlku1PmquH1o9ueW8L71bsjsefzszfRatqS3dpXS4R1zFh8CLyAyzsWySW_Xr5DI4hJX6NXpzS_m2lRTOhXV_go2wzgn1E9sFF6TqMr_IWCxDFRd6rEaWvPwiwBYUyGYZKvPcJpF4seklueFaHKo3kB5fQWLQ";
    #[test]
    fn checks_signature_claims_and_returning_account() {
        let keys: Keys = serde_json::from_value(serde_json::json!({"keys":[{
            "kty":"RSA","alg":"RS256","kid":"fixture","e":"AQAB","n":MODULUS,"use":"sig"
        }]}))
        .unwrap();
        let now = 1_600_000_100;
        let found = verified(&keys, TOKEN, "app_example", "test-nonce", None, now).unwrap();
        assert_eq!(found.subject, "user-example");
        assert_eq!(found.label, "sample@example.invalid");
        assert!(verified(&keys, TOKEN, "other", "test-nonce", None, now).is_err());
        assert!(verified(&keys, TOKEN, "app_example", "another", None, now).is_err());
        assert!(
            verified(
                &keys,
                TOKEN,
                "app_example",
                "test-nonce",
                Some("other"),
                now
            )
            .is_err()
        );
        assert!(verified(&keys, TOKEN, "app_example", "test-nonce", None, now + 1200).is_err());
        let signed = TOKEN.rsplit_once('.').unwrap().0;
        assert!(
            verified(
                &keys,
                &format!("{signed}.AAAA"),
                "app_example",
                "test-nonce",
                None,
                now
            )
            .is_err()
        );
    }
}
