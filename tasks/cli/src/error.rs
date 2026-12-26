use std::error::Error as StdError;
use std::fmt;
use std::io;

/// Application level error with an optional retained cause.
pub struct AppError {
    message: String,
    source: Option<Box<dyn StdError + Send + Sync + 'static>>,
}

impl AppError {
    pub fn new(message: impl Into<String>) -> Self {
        Self {
            message: message.into(),
            source: None,
        }
    }

    pub fn with_source(mut self, source: impl StdError + Send + Sync + 'static) -> Self {
        self.source = Some(Box::new(source));
        self
    }

    pub fn from_io(context: impl Into<String>, err: io::Error) -> Self {
        Self::new(context).with_source(err)
    }

    pub fn context(self, context: impl fmt::Display) -> Self {
        Self::new(format!("{}: {}", context, self.message)).with_optional_source(self.source)
    }

    fn with_optional_source(
        mut self,
        source: Option<Box<dyn StdError + Send + Sync + 'static>>,
    ) -> Self {
        self.source = source;
        self
    }

    pub fn message(&self) -> &str {
        &self.message
    }
}

impl fmt::Display for AppError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.message)
    }
}

impl fmt::Debug for AppError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "AppError({:?})", self.message)
    }
}

impl StdError for AppError {
    fn source(&self) -> Option<&(dyn StdError + 'static)> {
        self.source
            .as_ref()
            .map(|source| source.as_ref() as &(dyn StdError + 'static))
    }
}

impl From<io::Error> for AppError {
    fn from(value: io::Error) -> Self {
        Self::new(value.to_string()).with_source(value)
    }
}

impl From<String> for AppError {
    fn from(value: String) -> Self {
        Self::new(value)
    }
}

impl From<&str> for AppError {
    fn from(value: &str) -> Self {
        Self::new(value)
    }
}

/// Render a full error chain in the form used by logs and the terminal.
pub fn chain_string(error: &AppError) -> String {
    let mut rendered = error.to_string();
    let mut cursor = error.source();
    while let Some(cause) = cursor {
        let text = cause.to_string();
        if !text.is_empty() && !rendered.ends_with(&text) {
            rendered.push_str(": ");
            rendered.push_str(&text);
        }
        cursor = cause.source();
    }
    rendered
}
