//! Error type for the archive service.

use std::io;

use thiserror::Error;

use crate::util::errors::Ai00XError;

/// Errors raised by archive detection, listing, extraction and creation.
#[derive(Debug, Error)]
pub enum ArchiveError {
    #[error("unsupported archive format: {0}")]
    UnsupportedFormat(String),

    #[error("invalid archive: {0}")]
    InvalidArchive(String),

    #[error("invalid archive request: {0}")]
    InvalidRequest(String),

    #[error("unsafe archive path: {0}")]
    UnsafePath(String),

    #[error("archive limit exceeded: {0}")]
    LimitExceeded(String),

    #[error("encrypted archive is not supported yet: {0}")]
    EncryptedUnsupported(String),

    #[error("password required: {0}")]
    PasswordRequired(String),

    #[error("invalid password: {0}")]
    InvalidPassword(String),

    #[error("archive operation cancelled")]
    Cancelled,

    #[error("io error: {0}")]
    Io(#[from] io::Error),
}

pub type ArchiveResult<T> = Result<T, ArchiveError>;

impl From<zip::result::ZipError> for ArchiveError {
    fn from(err: zip::result::ZipError) -> Self {
        match err {
            zip::result::ZipError::Io(io_err) => Self::Io(io_err),
            zip::result::ZipError::InvalidPassword => Self::InvalidPassword("zip".to_string()),
            zip::result::ZipError::UnsupportedArchive(msg)
                if msg == zip::result::ZipError::PASSWORD_REQUIRED =>
            {
                Self::PasswordRequired("zip".to_string())
            }
            other => Self::InvalidArchive(other.to_string()),
        }
    }
}

impl From<ArchiveError> for Ai00XError {
    fn from(err: ArchiveError) -> Self {
        match err {
            ArchiveError::Io(io_err) => Ai00XError::Io(io_err),
            ArchiveError::Cancelled => Ai00XError::cancelled("archive operation cancelled"),
            ArchiveError::InvalidRequest(msg)
            | ArchiveError::UnsafePath(msg)
            | ArchiveError::PasswordRequired(msg)
            | ArchiveError::InvalidPassword(msg) => Ai00XError::validation(msg),
            other => Ai00XError::Service(other.to_string()),
        }
    }
}
