use serde::{Deserialize, Serialize};

use crate::endpoint::Endpoint;
use crate::side::Side;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SideConfig {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(flatten)]
    pub endpoint: Endpoint,
    #[serde(default = "enabled_by_default")]
    pub enabled: bool,
}

fn enabled_by_default() -> bool {
    true
}

impl From<Endpoint> for SideConfig {
    fn from(endpoint: Endpoint) -> Self {
        Self {
            name: None,
            endpoint,
            enabled: true,
        }
    }
}

impl SideConfig {
    pub fn effective_name(&self, side: Side, index: usize) -> String {
        self.name
            .clone()
            .unwrap_or_else(|| default_name(side, index))
    }
}

pub fn default_name(side: Side, index: usize) -> String {
    let prefix = match side {
        Side::A => 'a',
        Side::B => 'b',
    };
    format!("{prefix}{}", index + 1)
}
