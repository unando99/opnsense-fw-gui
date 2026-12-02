use serde::Serialize;

/// Errors returned to the frontend. Serialized as `{ kind, message }`.
#[derive(Debug, thiserror::Error)]
pub enum AppError {
    #[error("{0}")]
    Validation(String),
    #[error("Firewall not found")]
    NotFound,
    #[error("Secure storage error: {0}")]
    Keyring(String),
    #[error("Could not read or write settings: {0}")]
    Storage(String),
    #[error("{0}")]
    Apply(String),
    #[error("{0}")]
    Api(#[from] crate::opnsense::ApiError),
}

impl Serialize for AppError {
    fn serialize<S: serde::Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        use serde::ser::SerializeStruct;
        let kind = match self {
            AppError::Validation(_) => "validation",
            AppError::NotFound => "not_found",
            AppError::Keyring(_) => "keyring",
            AppError::Storage(_) => "storage",
            AppError::Apply(_) => "apply",
            AppError::Api(e) => e.kind(),
        };
        let mut st = s.serialize_struct("AppError", 2)?;
        st.serialize_field("kind", kind)?;
        st.serialize_field("message", &self.to_string())?;
        st.end()
    }
}

pub type AppResult<T> = Result<T, AppError>;
