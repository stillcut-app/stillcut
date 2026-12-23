//! Optional, explicit Sign in with ChatGPT for local desktop installations.
//! Neither the renderer nor the configured Stillcut server receives credentials.
mod auth;
mod callback;
mod identity;
mod plan;
mod vault;

use crate::{Cmd, local_page, ui};
use reqwest::Client;
use serde::Serialize;
use std::{
    path::PathBuf,
    sync::Mutex,
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tauri::{Manager, State, WebviewWindow};
use tauri_plugin_opener::OpenerExt;
use tokio_util::sync::CancellationToken;
use vault::{Accounts, Vault};
use zeroize::Zeroizing;

const ISSUER: &str = "https://auth.openai.com";
const AUTHORIZE: &str = "https://auth.openai.com/api/accounts/authorize";
const TOKEN: &str = "https://auth.openai.com/api/accounts/oauth/token";
const RESOURCE: &str = "https://api.openai.com/v1";
const USAGE: &str = "https://chatgpt.com/settings/usage";
const CONNECT: &str = "Connect a ChatGPT account in Stillcut settings to suggest cuts.";
const GRANT: &str = "Enable ChatGPT plan usage in Stillcut settings to suggest cuts.";
const NETWORK: &str = "Could not reach OpenAI. Check your connection and try again.";
const CANCELLED: &str = "ChatGPT request cancelled.";
const BUSY: &str = "A ChatGPT request is already in progress.";
const MAIN_ONLY: &str = "Open Stillcut on your desktop to use ChatGPT.";

// The single-instance plugin keeps this gate process-wide for the app.
// Never race a rotating refresh token or switch accounts during a request.
#[derive(Default)]
pub(crate) struct Assistant(Mutex<Option<CancellationToken>>);

struct Operation<'a> {
    owner: &'a Assistant,
    cancel: CancellationToken,
}

impl Assistant {
    fn begin(&self) -> Cmd<Operation<'_>> {
        let mut current = self.0.lock().map_err(|_| BUSY)?;
        if current.is_some() {
            return Err(BUSY.into());
        }
        let cancel = CancellationToken::new();
        *current = Some(cancel.clone());
        Ok(Operation {
            owner: self,
            cancel,
        })
    }
}

impl Drop for Operation<'_> {
    fn drop(&mut self) {
        if let Ok(mut current) = self.owner.0.lock() {
            current.take();
        }
    }
}

fn trusted(window: &WebviewWindow) -> Cmd<()> {
    if window.label() != "main"
        || !window.url().is_ok_and(|url| local_page(&url))
        || !ui::regular_window(window.app_handle())
        || !window.is_visible().unwrap_or(false)
    {
        return Err(MAIN_ONLY.into());
    }
    Ok(())
}

fn host_path(window: &WebviewWindow) -> Cmd<PathBuf> {
    trusted(window)?;
    Ok(window
        .path()
        .app_config_dir()
        .map_err(|_| MAIN_ONLY)?
        .join("chatgpt-host-id"))
}

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

fn client() -> Cmd<Client> {
    Client::builder()
        .https_only(true)
        .redirect(reqwest::redirect::Policy::none())
        .referer(false)
        .user_agent(concat!("Stillcut/", env!("CARGO_PKG_VERSION")))
        .timeout(Duration::from_secs(16))
        .connect_timeout(Duration::from_secs(8))
        .build()
        .map_err(|_| NETWORK.into())
}

async fn read(mut response: reqwest::Response, limit: usize) -> Cmd<Zeroizing<Vec<u8>>> {
    let mut buffer = Zeroizing::new(Vec::new());
    while let Some(chunk) = response.chunk().await.map_err(|_| NETWORK)? {
        if chunk.len() > limit.saturating_sub(buffer.len()) {
            return Err("OpenAI returned an oversized response. Try again.".into());
        }
        buffer.extend_from_slice(&chunk);
    }
    Ok(buffer)
}

fn error_code(value: &serde_json::Value) -> &str {
    value
        .pointer("/response/error/code")
        .or_else(|| value.pointer("/error/code"))
        .or_else(|| value.get("code"))
        .or_else(|| value.get("error"))
        .and_then(|code| code.as_str())
        .unwrap_or_default()
}

#[derive(Serialize)]
struct ProfileStatus {
    id: String,
    nickname: String,
    connected: bool,
    sharing: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Status {
    available: bool,
    connected: bool,
    sharing: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    nickname: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    selected: Option<String>,
    usage_url: &'static str,
    profiles: Vec<ProfileStatus>,
}

fn status(accounts: &Accounts) -> Status {
    let time = now();
    let profiles: Vec<_> = accounts
        .profiles
        .iter()
        .map(|record| {
            let session = record.session.as_ref();
            ProfileStatus {
                id: record.id.clone(),
                nickname: record.nickname.clone(),
                connected: session.is_some_and(|s| s.connected(time)),
                sharing: session.is_some_and(|s| s.sharing(time)),
            }
        })
        .collect();
    let selected = accounts.lookup(None).map(|i| &profiles[i]);
    Status {
        available: true,
        connected: selected.is_some_and(|s| s.connected),
        sharing: selected.is_some_and(|s| s.sharing),
        nickname: selected.map(|s| s.nickname.clone()),
        selected: selected.map(|s| s.id.clone()),
        usage_url: USAGE,
        profiles,
    }
}

#[tauri::command]
pub(crate) async fn assistant_status(
    window: WebviewWindow,
    state: State<'_, Assistant>,
) -> Cmd<Status> {
    let path = host_path(&window)?;
    let _operation = state.begin()?;
    // No OS store access until a user has explicitly attempted sign-in.
    Ok(match Vault::open(path, false).await {
        Ok(Some(vault)) => status(&vault.accounts),
        Ok(None) => status(&Accounts::default()),
        Err(_) => Status {
            available: false,
            ..status(&Accounts::default())
        },
    })
}

#[tauri::command]
pub(crate) async fn assistant_connect(
    window: WebviewWindow,
    state: State<'_, Assistant>,
    profile: Option<String>,
) -> Cmd<Status> {
    let path = host_path(&window)?;
    let operation = state.begin()?;
    let mut vault = Vault::open(path, true).await?.ok_or(CONNECT)?;
    auth::connect(&window, &mut vault, profile.as_deref(), &operation.cancel).await?;
    Ok(status(&vault.accounts))
}

#[tauri::command]
pub(crate) async fn assistant_disconnect(
    window: WebviewWindow,
    state: State<'_, Assistant>,
) -> Cmd<Status> {
    let path = host_path(&window)?;
    let _operation = state.begin()?;
    let Some(mut vault) = Vault::open(path, false).await? else {
        return Ok(status(&Accounts::default()));
    };
    auth::disconnect(&mut vault).await?;
    Ok(status(&vault.accounts))
}

#[tauri::command]
pub(crate) async fn assistant_manage_usage(window: WebviewWindow) -> Cmd<()> {
    trusted(&window)?;
    window
        .opener()
        .open_url(USAGE, None::<String>)
        .map_err(|_| "Open ChatGPT settings to review your usage.".into())
}

#[tauri::command]
pub(crate) async fn assistant_cancel(
    window: WebviewWindow,
    state: State<'_, Assistant>,
) -> Cmd<()> {
    if window.label() != "main" || !window.url().is_ok_and(|url| local_page(&url)) {
        return Err(MAIN_ONLY.into());
    }
    if let Some(cancel) = state.inner().0.lock().map_err(|_| BUSY)?.as_ref() {
        cancel.cancel();
    }
    Ok(())
}

#[tauri::command]
pub(crate) async fn assistant_plan(
    window: WebviewWindow,
    state: State<'_, Assistant>,
    cues: Vec<plan::Cue>,
    instruction: String,
) -> Cmd<Vec<plan::Cut>> {
    let path = host_path(&window)?;
    let operation = state.begin()?;
    let input = plan::Input::new(cues, instruction)?;
    let mut vault = Vault::open(path, false).await?.ok_or(CONNECT)?;
    let index = vault.accounts.lookup(None).ok_or(CONNECT)?;
    let http = client()?;
    // Let an in-flight token rotation finish and commit even if the user
    // cancels before model discovery. No transcript is sent when cancelled.
    let access = auth::access(&http, &mut vault, index).await?;
    trusted(&window)?;
    tokio::select! {
        biased;
        _=operation.cancel.cancelled()=>Err(CANCELLED.into()),
        cuts=plan::suggest(&http,access,input)=>cuts
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn exclusive_operation_can_be_cancelled_and_restarted() {
        let owner = Assistant::default();
        let op = owner.begin().unwrap();
        assert!(owner.begin().is_err());
        owner.0.lock().unwrap().as_ref().unwrap().cancel();
        assert!(op.cancel.is_cancelled());
        drop(op);
        assert!(!owner.begin().unwrap().cancel.is_cancelled());
    }

    #[test]
    fn identity_and_inference_grants_are_separate_and_ipc_is_redacted() {
        let profile = vault::Profile {
            id: "public-id".into(),
            client: "private-client".into(),
            subject: "private-subject".into(),
            nickname: "Example".into(),
            session: Some(vault::Session {
                access: "private-access".into(),
                refresh: "private-refresh".into(),
                identity: "private-identity".into(),
                scopes: "openid chatgpt.tokens.use.direct.extra".into(),
                expires: now() + 120,
                renewable_until: now() + 600,
                earliest_refresh: 0,
            }),
        };
        let mut accounts = Accounts {
            selected: Some(profile.id.clone()),
            pending: Some("private-next".into()),
            profiles: vec![profile],
        };
        let first = status(&accounts);
        assert!(first.connected && !first.sharing);
        assert!(!serde_json::to_string(&first).unwrap().contains("private-"));
        accounts.profiles[0].session.as_mut().unwrap().scopes =
            "openid chatgpt.tokens.use.direct".into();
        assert!(status(&accounts).sharing);
        accounts.profiles[0].session = None;
        assert!(!status(&accounts).connected);
    }
}
