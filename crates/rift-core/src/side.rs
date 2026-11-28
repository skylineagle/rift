use std::fmt;
use std::str::FromStr;

use serde::{Deserialize, Serialize};

use crate::error::Error;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum Side {
    A,
    B,
}

impl Side {
    pub fn opposite(self) -> Side {
        match self {
            Side::A => Side::B,
            Side::B => Side::A,
        }
    }
}

impl fmt::Display for Side {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Side::A => formatter.write_str("A"),
            Side::B => formatter.write_str("B"),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub struct ConnectionId {
    pub side: Side,
    pub name: String,
}

impl ConnectionId {
    pub fn new(side: Side, name: impl Into<String>) -> Self {
        Self {
            side,
            name: name.into(),
        }
    }

    pub fn any_on(side: Side) -> Self {
        Self::new(side, "")
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "String", into = "String")]
pub enum Target {
    A,
    B,
    Both,
    Connection(String),
}

impl Target {
    pub fn matches(&self, connection: &ConnectionId) -> bool {
        match self {
            Target::A => connection.side == Side::A,
            Target::B => connection.side == Side::B,
            Target::Both => true,
            Target::Connection(name) => *name == connection.name,
        }
    }
}

impl fmt::Display for Target {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Target::A => formatter.write_str("A"),
            Target::B => formatter.write_str("B"),
            Target::Both => formatter.write_str("Both"),
            Target::Connection(name) => formatter.write_str(name),
        }
    }
}

impl From<Target> for String {
    fn from(target: Target) -> Self {
        target.to_string()
    }
}

impl TryFrom<String> for Target {
    type Error = Error;

    fn try_from(input: String) -> Result<Self, Error> {
        input.parse()
    }
}

impl FromStr for Target {
    type Err = Error;

    fn from_str(input: &str) -> Result<Self, Error> {
        let name = input.trim();
        match name.to_ascii_lowercase().as_str() {
            "" => Err(Error::InvalidPayload(
                "target cannot be empty, expected a, b, both or a connection name".to_string(),
            )),
            "a" => Ok(Target::A),
            "b" => Ok(Target::B),
            "both" => Ok(Target::Both),
            _ => Ok(Target::Connection(name.to_string())),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_sides_case_insensitively_and_everything_else_as_a_connection() {
        assert_eq!("A".parse::<Target>().unwrap(), Target::A);
        assert_eq!("b".parse::<Target>().unwrap(), Target::B);
        assert_eq!("BOTH".parse::<Target>().unwrap(), Target::Both);
        assert_eq!(
            "modem".parse::<Target>().unwrap(),
            Target::Connection("modem".into())
        );
        assert!("".parse::<Target>().is_err());
    }

    #[test]
    fn matches_whole_sides_or_one_connection() {
        let a1 = ConnectionId::new(Side::A, "a1");
        let b1 = ConnectionId::new(Side::B, "b1");
        assert!(Target::A.matches(&a1) && !Target::A.matches(&b1));
        assert!(Target::Both.matches(&a1) && Target::Both.matches(&b1));
        assert!(Target::Connection("b1".into()).matches(&b1));
        assert!(!Target::Connection("b1".into()).matches(&a1));
    }
}
