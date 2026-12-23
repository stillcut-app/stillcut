use axum::{
    Json,
    http::StatusCode,
    response::{IntoResponse, Response},
};
use serde_json::json;

pub type Result<T> = std::result::Result<T, Error>;
pub struct Error(pub StatusCode, pub &'static str);
pub fn bad(msg: &'static str) -> Error {
    Error(StatusCode::BAD_REQUEST, msg)
}
pub fn missing() -> Error {
    Error(
        StatusCode::NOT_FOUND,
        "This link has expired or was removed.",
    )
}
pub fn auth() -> Error {
    Error(
        StatusCode::UNAUTHORIZED,
        "Open your library again to continue.",
    )
}
pub fn busy() -> Error {
    Error(
        StatusCode::SERVICE_UNAVAILABLE,
        "The server is busy. Please try again in a moment.",
    )
}
pub fn limited() -> Error {
    Error(
        StatusCode::TOO_MANY_REQUESTS,
        "Too many requests. Try again in a minute.",
    )
}
pub fn too_large() -> Error {
    Error(
        StatusCode::PAYLOAD_TOO_LARGE,
        "This capture exceeds the server’s file size limit.",
    )
}

impl IntoResponse for Error {
    fn into_response(self) -> Response {
        (self.0, Json(json!({"error":self.1}))).into_response()
    }
}

impl<E> From<E> for Error
where
    E: Into<anyhow::Error>,
{
    fn from(e: E) -> Self {
        eprintln!("Stillcut error: {:#}", e.into());
        Self(
            StatusCode::INTERNAL_SERVER_ERROR,
            "The server couldn’t finish that request. Please try again.",
        )
    }
}
