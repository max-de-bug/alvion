//! Why the engine turned a request down: a code for the website, and words for the trader.

use std::fmt;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum EngineError {
    /// The request can't work as it is. Sending it again won't help.
    Refused { code: &'static str, message: String },
    /// The engine itself is in trouble, for example Ink is out of reach. The website may offer another way.
    Internal(String),
}

impl EngineError {
    pub fn refused(code: &'static str, message: impl Into<String>) -> Self {
        Self::Refused { code, message: message.into() }
    }

    pub fn code(&self) -> &'static str {
        match self {
            Self::Refused { code, .. } => code,
            Self::Internal(_) => "INTERNAL_ENGINE_ERROR",
        }
    }

    /// A transaction that didn't go through. Only trouble on the way to Ink is the engine's fault.
    pub fn not_sent(reason: String) -> Self {
        if reason.starts_with("Ink is not reachable") || reason.contains("no ETH left") {
            Self::Internal(reason)
        } else {
            Self::refused("NOT_DONE", reason)
        }
    }
}

impl fmt::Display for EngineError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Refused { message, .. } => f.write_str(message),
            Self::Internal(message) => f.write_str(message),
        }
    }
}

impl std::error::Error for EngineError {}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_trouble_on_the_way_is_the_engines_fault() {
        let unreachable = EngineError::not_sent("Ink is not reachable: timeout".to_string());
        assert_eq!(unreachable.code(), "INTERNAL_ENGINE_ERROR");
        let refused = EngineError::not_sent("This trade is already closed".to_string());
        assert_eq!(refused.code(), "NOT_DONE");
        assert_eq!(refused.to_string(), "This trade is already closed");
    }
}
