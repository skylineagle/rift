use std::collections::HashSet;
use std::fmt;
use std::fs;
use std::path::Path;

use serde::de::value::{MapAccessDeserializer, SeqAccessDeserializer};
use serde::de::{DeserializeOwned, MapAccess, SeqAccess, Visitor};
use serde::{Deserialize, Deserializer, Serialize, Serializer};

use crate::error::{Error, Result};
use crate::side::{ConnectionId, Side};
use crate::side_config::SideConfig;
use crate::workflow::Workflow;

const RESERVED_NAMES: [&str; 3] = ["a", "b", "both"];

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Profile {
    pub name: String,
    #[serde(deserialize_with = "one_or_many", serialize_with = "single_or_many")]
    pub a: Vec<SideConfig>,
    #[serde(deserialize_with = "one_or_many", serialize_with = "single_or_many")]
    pub b: Vec<SideConfig>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub workflows: Vec<Workflow>,
}

struct OneOrMany;

impl<'de> Visitor<'de> for OneOrMany {
    type Value = Vec<SideConfig>;

    fn expecting(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("a connection table or an array of connection tables")
    }

    fn visit_map<Access: MapAccess<'de>>(
        self,
        map: Access,
    ) -> std::result::Result<Self::Value, Access::Error> {
        SideConfig::deserialize(MapAccessDeserializer::new(map)).map(|single| vec![single])
    }

    fn visit_seq<Access: SeqAccess<'de>>(
        self,
        sequence: Access,
    ) -> std::result::Result<Self::Value, Access::Error> {
        Vec::deserialize(SeqAccessDeserializer::new(sequence))
    }
}

fn one_or_many<'de, D: Deserializer<'de>>(
    deserializer: D,
) -> std::result::Result<Vec<SideConfig>, D::Error> {
    deserializer.deserialize_any(OneOrMany)
}

fn single_or_many<S: Serializer>(
    connections: &[SideConfig],
    serializer: S,
) -> std::result::Result<S::Ok, S::Error> {
    match connections {
        [single] if single.name.is_none() => single.serialize(serializer),
        many => many.serialize(serializer),
    }
}

impl Profile {
    pub fn single(name: impl Into<String>, a: SideConfig, b: SideConfig) -> Self {
        Self {
            name: name.into(),
            a: vec![a],
            b: vec![b],
            workflows: Vec::new(),
        }
    }

    pub fn connections(&self, side: Side) -> &[SideConfig] {
        match side {
            Side::A => &self.a,
            Side::B => &self.b,
        }
    }

    pub fn connections_mut(&mut self, side: Side) -> &mut Vec<SideConfig> {
        match side {
            Side::A => &mut self.a,
            Side::B => &mut self.b,
        }
    }

    pub fn connection_ids(&self) -> Vec<ConnectionId> {
        [Side::A, Side::B]
            .into_iter()
            .flat_map(|side| {
                self.connections(side)
                    .iter()
                    .enumerate()
                    .map(move |(index, config)| {
                        ConnectionId::new(side, config.effective_name(side, index))
                    })
            })
            .collect()
    }

    pub fn connection_mut(&mut self, name: &str) -> Option<&mut SideConfig> {
        let id = self
            .connection_ids()
            .into_iter()
            .find(|id| id.name == name)?;
        let index = self
            .connection_ids()
            .iter()
            .filter(|other| other.side == id.side)
            .position(|other| other.name == name)?;
        self.connections_mut(id.side).get_mut(index)
    }

    pub fn add_connection(&mut self, side: Side, config: SideConfig) -> Result<()> {
        self.connections_mut(side).push(config);
        let outcome = self.validate();
        if outcome.is_err() {
            self.connections_mut(side).pop();
        }
        outcome
    }

    pub fn remove_connection(&mut self, name: &str) -> Result<()> {
        let id = self
            .connection_ids()
            .into_iter()
            .find(|id| id.name == name)
            .ok_or_else(|| Error::ConnectionNotFound(name.to_string()))?;
        if self.connections(id.side).len() == 1 {
            return Err(invalid(format!(
                "{} side {} needs at least one connection",
                self.name, id.side
            )));
        }
        let names: Vec<String> = self
            .connection_ids()
            .into_iter()
            .filter(|other| other.side == id.side)
            .map(|other| other.name)
            .collect();
        let connections = self.connections_mut(id.side);
        for (config, config_name) in connections.iter_mut().zip(&names) {
            config.name = Some(config_name.clone());
        }
        connections.retain(|config| config.name.as_deref() != Some(name));
        Ok(())
    }

    pub fn rename_connection(&mut self, old_name: &str, new_name: &str) -> Result<()> {
        let new_name = new_name.trim();
        if new_name.is_empty() || RESERVED_NAMES.contains(&new_name.to_lowercase().as_str()) {
            return Err(invalid(format!(
                "{} connection name `{new_name}` is not allowed",
                self.name
            )));
        }
        if new_name == old_name {
            return Ok(());
        }
        if self.connection_ids().iter().any(|id| id.name == new_name) {
            return Err(invalid(format!(
                "{} already has a connection named `{new_name}`",
                self.name
            )));
        }
        self.connection_mut(old_name)
            .ok_or_else(|| Error::ConnectionNotFound(old_name.to_string()))?
            .name = Some(new_name.to_string());
        for workflow in &mut self.workflows {
            workflow.retarget_connection(old_name, new_name);
        }
        Ok(())
    }

    pub fn validate(&self) -> Result<()> {
        for side in [Side::A, Side::B] {
            if self.connections(side).is_empty() {
                return Err(invalid(format!(
                    "{} side {side} needs at least one connection",
                    self.name
                )));
            }
        }
        self.validate_names()?;
        self.validate_binds()
    }

    fn validate_names(&self) -> Result<()> {
        let mut seen = HashSet::new();
        for id in self.connection_ids() {
            if id.name.trim().is_empty()
                || RESERVED_NAMES.contains(&id.name.to_lowercase().as_str())
            {
                return Err(invalid(format!(
                    "{} connection name `{}` is not allowed",
                    self.name, id.name
                )));
            }
            if !seen.insert(id.name.clone()) {
                return Err(invalid(format!(
                    "{} has more than one connection named `{}`",
                    self.name, id.name
                )));
            }
        }
        Ok(())
    }

    fn validate_binds(&self) -> Result<()> {
        let mut seen = HashSet::new();
        let binds = self
            .a
            .iter()
            .chain(&self.b)
            .filter_map(|config| config.endpoint.bind_address())
            .filter(|bind| !bind.ends_with(":0"));
        for bind in binds {
            if !seen.insert(bind) {
                return Err(invalid(format!(
                    "{} binds `{bind}` more than once",
                    self.name
                )));
            }
        }
        Ok(())
    }
}

fn invalid(message: String) -> Error {
    Error::InvalidProfile(message)
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct ProfileStore {
    #[serde(rename = "profile", default)]
    profiles: Vec<Profile>,
    #[serde(flatten)]
    other_sections: toml::Table,
}

impl ProfileStore {
    pub fn load(path: &Path) -> Result<Self> {
        Ok(toml::from_str(&fs::read_to_string(path)?)?)
    }

    pub fn load_or_default(path: &Path) -> Result<Self> {
        if path.exists() {
            Self::load(path)
        } else {
            Ok(Self::default())
        }
    }

    pub fn save(&self, path: &Path) -> Result<()> {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent)?;
        }
        fs::write(path, toml::to_string_pretty(self)?)?;
        Ok(())
    }

    pub fn section<T: DeserializeOwned + Default>(&self, name: &str) -> Result<T> {
        match self.other_sections.get(name) {
            Some(section) => Ok(section.clone().try_into()?),
            None => Ok(T::default()),
        }
    }

    pub fn set_section<T: Serialize>(&mut self, name: &str, value: &T) -> Result<()> {
        self.other_sections
            .insert(name.to_string(), toml::Value::try_from(value)?);
        Ok(())
    }

    pub fn import_atomic(&mut self, profiles: Vec<Profile>, path: &Path) -> Result<()> {
        let mut next = self.clone();
        for profile in profiles {
            next.add(profile)?;
        }
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent)?;
        }
        let parent = path.parent().unwrap_or_else(|| Path::new("."));
        let mut file = tempfile::NamedTempFile::new_in(parent)?;
        use std::io::Write;
        file.write_all(toml::to_string_pretty(&next)?.as_bytes())?;
        file.as_file().sync_all()?;
        file.persist(path).map_err(|error| error.error)?;
        *self = next;
        Ok(())
    }

    pub fn list(&self) -> &[Profile] {
        &self.profiles
    }

    pub fn get(&self, name: &str) -> Option<&Profile> {
        self.profiles.iter().find(|profile| profile.name == name)
    }

    pub fn add(&mut self, profile: Profile) -> Result<()> {
        profile.validate()?;
        if self.get(&profile.name).is_some() {
            return Err(Error::ProfileExists(profile.name));
        }
        self.profiles.push(profile);
        Ok(())
    }

    pub fn upsert(&mut self, replacing: Option<&str>, profile: Profile) -> Result<()> {
        profile.validate()?;
        let existing = replacing.unwrap_or(&profile.name);
        let renamed = existing != profile.name;
        if renamed && self.get(&profile.name).is_some() {
            return Err(Error::ProfileExists(profile.name));
        }
        match self
            .profiles
            .iter_mut()
            .find(|candidate| candidate.name == existing)
        {
            Some(slot) => *slot = profile,
            None => self.profiles.push(profile),
        }
        Ok(())
    }

    pub fn remove(&mut self, name: &str) -> Result<Profile> {
        let index = self
            .profiles
            .iter()
            .position(|profile| profile.name == name)
            .ok_or_else(|| Error::ProfileNotFound(name.to_string()))?;
        Ok(self.profiles.remove(index))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::side::Side;

    const EXAMPLE: &str = r#"
[[profile]]
name = "gps"
a = { kind = "tcp-server", bind = "0.0.0.0:9000" }
b = { kind = "uart", port = "/dev/ttyUSB0", baud_rate = 9600 }
"#;

    #[test]
    fn parses_example_with_uart_defaults() {
        let store: ProfileStore = toml::from_str(EXAMPLE).unwrap();
        let profile = store.get("gps").unwrap();
        assert_eq!(
            profile.b,
            vec![
                "uart:///dev/ttyUSB0?baud=9600&parity=none&data_bits=8&stop_bits=1&flow=none"
                    .parse()
                    .unwrap()
            ]
        );
    }

    #[test]
    fn old_tcp_and_udp_entries_load_with_defaults() {
        let store: ProfileStore = toml::from_str(
            r#"
[[profile]]
name = "old"
a = { kind = "tcp-client", address = "h:1" }
b = { kind = "udp-server", bind = "0.0.0.0:2" }
"#,
        )
        .unwrap();
        let profile = store.get("old").unwrap();
        assert_eq!(profile.a, vec!["tcp://h:1".parse().unwrap()]);
        assert_eq!(profile.b, vec!["udp-server://0.0.0.0:2".parse().unwrap()]);
    }

    #[test]
    fn enabled_defaults_to_true_and_can_be_switched_off() {
        let store: ProfileStore = toml::from_str(
            r#"
[[profile]]
name = "mixed"
a = { kind = "tcp-client", address = "h:1" }
b = { kind = "udp-server", bind = "0.0.0.0:2", enabled = false }
"#,
        )
        .unwrap();
        let profile = store.get("mixed").unwrap();
        assert!(profile.a[0].enabled);
        assert!(!profile.b[0].enabled);
        let reloaded: ProfileStore =
            toml::from_str(&toml::to_string_pretty(&store).unwrap()).unwrap();
        assert_eq!(reloaded, store);
    }

    #[test]
    fn round_trips_through_file() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("nested").join("rift.toml");
        let mut store = ProfileStore::default();
        store
            .add(Profile::single(
                "gps",
                "tcp-server://0.0.0.0:9000".parse().unwrap(),
                "uart:///dev/ttyUSB0?baud=9600&parity=even".parse().unwrap(),
            ))
            .unwrap();
        store
            .add(Profile::single(
                "udp",
                "udp://127.0.0.1:7000?bind=0.0.0.0:7001".parse().unwrap(),
                "tcp://localhost:9".parse().unwrap(),
            ))
            .unwrap();
        store.save(&path).unwrap();
        assert_eq!(ProfileStore::load(&path).unwrap(), store);
    }

    #[test]
    fn upsert_replaces_in_place_and_handles_rename() {
        let mut store: ProfileStore = toml::from_str(EXAMPLE).unwrap();
        let mut renamed = store.get("gps").unwrap().clone();
        renamed.name = "gps-2".into();
        store.upsert(Some("gps"), renamed.clone()).unwrap();
        assert!(store.get("gps").is_none());
        assert_eq!(store.list()[0], renamed);
        let mut clash = renamed.clone();
        clash.name = "other".into();
        store.upsert(None, clash.clone()).unwrap();
        clash.name = "gps-2".into();
        assert!(store.upsert(Some("other"), clash).is_err());
    }

    #[test]
    fn atomic_import_preserves_store_on_collision_and_write_failure() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("rift.toml");
        let mut store: ProfileStore = toml::from_str(EXAMPLE).unwrap();
        store.save(&path).unwrap();
        let original = store.clone();
        let mut incoming = store.list()[0].clone();
        incoming.name = "new".into();
        assert!(store
            .import_atomic(vec![incoming.clone(), original.list()[0].clone()], &path)
            .is_err());
        assert_eq!(store, original);
        assert_eq!(ProfileStore::load(&path).unwrap(), original);
        assert!(store
            .import_atomic(vec![incoming.clone()], directory.path())
            .is_err());
        assert_eq!(store, original);
        store.import_atomic(vec![incoming], &path).unwrap();
        assert_eq!(store.list().len(), 2);
        assert_eq!(ProfileStore::load(&path).unwrap(), store);
    }

    #[test]
    fn websocket_and_rabbitmq_sides_load_from_toml_and_round_trip() {
        let store: ProfileStore = toml::from_str(
            r#"
[[profile]]
name = "broker"
a = { kind = "websocket-server", bind = "0.0.0.0:8080", path = "/feed", format = "json", json_value = "json" }
b = { kind = "rabbitmq", url = "amqp://guest:guest@localhost:5672", exchange = "events", exchange_type = "topic", routing_key = "rift.out", queue = "rift.in", queue_type = "quorum", max_length = 1000 }

[[profile]]
name = "client"
a = { kind = "websocket-client", url = "wss://example.com/socket", format = "base64" }
b = { kind = "tcp-client", address = "h:1" }
"#,
        )
        .unwrap();
        let broker = store.get("broker").unwrap();
        assert_eq!(
            broker.a,
            vec!["ws-server://0.0.0.0:8080/feed?format=json&json_value=json"
                .parse()
                .unwrap()]
        );
        assert_eq!(
            broker.b,
            vec!["amqp://guest:guest@localhost:5672?exchange=events&exchange_type=topic&routing_key=rift.out&queue=rift.in&queue_type=quorum&max_length=1000"
                .parse()
                .unwrap()]
        );
        assert_eq!(
            store.get("client").unwrap().a,
            vec!["wss://example.com/socket?format=base64".parse().unwrap()]
        );
        let reloaded: ProfileStore =
            toml::from_str(&toml::to_string_pretty(&store).unwrap()).unwrap();
        assert_eq!(reloaded, store);
    }

    #[test]
    fn add_and_remove_rules() {
        let mut store: ProfileStore = toml::from_str(EXAMPLE).unwrap();
        let duplicate = store.get("gps").unwrap().clone();
        assert!(store.add(duplicate).is_err());
        assert!(store.remove("missing").is_err());
        store.remove("gps").unwrap();
        assert!(store.list().is_empty());
    }

    #[test]
    fn keeps_unknown_sections_and_workflows_across_load_and_save() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("rift.toml");
        let content = r#"
[[profile]]
name = "gps"
a = { kind = "tcp-client", address = "h:1" }
b = { kind = "tcp-client", address = "h:2" }

[[profile.workflows]]
name = "heartbeat"
autostart = true
repeat = 10
steps = [
  { action = "send", target = "Both", format = "text", payload = "PING\\r\\n" },
  { action = "wait", millis = 1000 },
]

[logging]
level = "debug"

[logging.http]
enabled = true
headers = { Authorization = "ApiKey xyz" }
"#;
        fs::write(&path, content).unwrap();
        let store = ProfileStore::load(&path).unwrap();
        assert_eq!(store.get("gps").unwrap().workflows[0].steps.len(), 2);
        store.save(&path).unwrap();
        assert_eq!(ProfileStore::load(&path).unwrap(), store);
        let original: toml::Table = toml::from_str(content).unwrap();
        let saved: toml::Table = toml::from_str(&fs::read_to_string(&path).unwrap()).unwrap();
        assert_eq!(saved["logging"], original["logging"]);
        assert_eq!(
            saved["profile"][0]["workflows"],
            original["profile"][0]["workflows"]
        );
    }

    #[test]
    fn sections_default_when_absent_and_can_be_replaced() {
        let mut store: ProfileStore = toml::from_str(EXAMPLE).unwrap();
        assert!(store.section::<toml::Table>("logging").unwrap().is_empty());
        let mut logging = toml::Table::new();
        logging.insert("level".into(), "warn".into());
        store.set_section("logging", &logging).unwrap();
        assert_eq!(store.section::<toml::Table>("logging").unwrap(), logging);
        assert!(store.section::<Vec<String>>("logging").is_err());
    }

    const MULTIPLE: &str = r#"
[[profile]]
name = "fan"

[[profile.a]]
name = "dashboard"
kind = "tcp-server"
bind = "0.0.0.0:9000"

[[profile.a]]
kind = "tcp-server"
bind = "0.0.0.0:9001"

[[profile.b]]
kind = "uart"
port = "/dev/ttyUSB0"
baud_rate = 9600
"#;

    #[test]
    fn single_inline_table_loads_as_one_connection() {
        let store: ProfileStore = toml::from_str(EXAMPLE).unwrap();
        let profile = store.get("gps").unwrap();
        assert_eq!(profile.a.len(), 1);
        assert_eq!(profile.b.len(), 1);
        assert_eq!(profile.a[0].name, None);
        assert_eq!(
            profile.connection_ids(),
            vec![
                ConnectionId::new(Side::A, "a1"),
                ConnectionId::new(Side::B, "b1")
            ]
        );
    }

    #[test]
    fn array_forms_load_several_named_and_unnamed_connections() {
        let store: ProfileStore = toml::from_str(MULTIPLE).unwrap();
        let profile = store.get("fan").unwrap();
        assert_eq!(profile.a.len(), 2);
        assert_eq!(profile.a[0].name.as_deref(), Some("dashboard"));
        assert_eq!(profile.a[1].name, None);
        let names: Vec<String> = profile
            .connection_ids()
            .into_iter()
            .map(|id| id.name)
            .collect();
        assert_eq!(names, ["dashboard", "a2", "b1"]);
        let inline: ProfileStore = toml::from_str(
            r#"
[[profile]]
name = "inline"
a = [{ kind = "tcp-client", address = "h:1" }, { kind = "tcp-client", address = "h:2" }]
b = { kind = "tcp-client", address = "h:3" }
"#,
        )
        .unwrap();
        assert_eq!(inline.get("inline").unwrap().a.len(), 2);
        assert!(inline.get("inline").unwrap().validate().is_ok());
    }

    #[test]
    fn single_unnamed_connections_keep_the_single_table_form() {
        let store: ProfileStore = toml::from_str(EXAMPLE).unwrap();
        let written = toml::to_string_pretty(&store).unwrap();
        assert!(!written.contains("[[profile.a]]"));
        assert!(!written.contains("[[profile.b]]"));
        let rewritten: toml::Table = toml::from_str(&written).unwrap();
        assert!(rewritten["profile"][0]["a"].is_table());
        assert!(rewritten["profile"][0]["b"].is_table());
        assert_eq!(toml::from_str::<ProfileStore>(&written).unwrap(), store);
    }

    #[test]
    fn several_or_named_connections_are_written_as_arrays_and_round_trip() {
        let store: ProfileStore = toml::from_str(MULTIPLE).unwrap();
        let written = toml::to_string_pretty(&store).unwrap();
        assert!(written.contains("[[profile.a]]"));
        assert!(!written.contains("[[profile.b]]"));
        let reloaded: ProfileStore = toml::from_str(&written).unwrap();
        assert_eq!(reloaded, store);
        let named: ProfileStore = toml::from_str(
            r#"
[[profile]]
name = "named"
a = { name = "only", kind = "tcp-client", address = "h:1" }
b = { kind = "tcp-client", address = "h:2" }
"#,
        )
        .unwrap();
        let written = toml::to_string_pretty(&named).unwrap();
        assert!(written.contains("[[profile.a]]"));
        assert!(!written.contains("[[profile.b]]"));
        assert_eq!(toml::from_str::<ProfileStore>(&written).unwrap(), named);
    }

    fn invalid(a: &str, b: &str) -> String {
        let store: ProfileStore =
            toml::from_str(&format!("[[profile]]\nname = \"p\"\na = {a}\nb = {b}\n")).unwrap();
        store.get("p").unwrap().validate().unwrap_err().to_string()
    }

    #[test]
    fn validation_rejects_empty_sides_duplicate_names_and_repeated_binds() {
        let client = r#"{ kind = "tcp-client", address = "h:1" }"#;
        assert!(invalid("[]", client).contains("side A needs at least one connection"));
        assert!(invalid(client, "[]").contains("side B needs at least one connection"));
        let named =
            |name: &str| format!(r#"{{ name = "{name}", kind = "tcp-client", address = "h:1" }}"#);
        assert!(
            invalid(&format!("[{}, {}]", named("x"), named("x")), client)
                .contains("more than one connection named `x`")
        );
        assert!(invalid(&format!("[{}]", named("b1")), client)
            .contains("more than one connection named `b1`"));
        assert!(invalid(&format!("[{}]", named("Both")), client).contains("not allowed"));
        let server = r#"{ kind = "tcp-server", bind = "0.0.0.0:9000" }"#;
        let udp = r#"{ kind = "udp-server", bind = "0.0.0.0:9000" }"#;
        assert!(invalid(&format!("[{server}, {udp}]"), client).contains("binds `0.0.0.0:9000`"));
        assert!(invalid(server, udp).contains("binds `0.0.0.0:9000`"));
    }

    #[test]
    fn store_refuses_to_add_or_save_invalid_profiles() {
        let mut store = ProfileStore::default();
        let mut profile = Profile::single(
            "p",
            "tcp://h:1".parse().unwrap(),
            "tcp://h:2".parse().unwrap(),
        );
        profile.b.clear();
        assert!(store.add(profile.clone()).is_err());
        assert!(store.upsert(None, profile).is_err());
        assert!(store.list().is_empty());
    }
}

#[cfg(test)]
mod rename_tests {
    use super::*;
    use crate::payload::PayloadFormat;
    use crate::side::Target;
    use crate::workflow::{Workflow, WorkflowStep};

    fn profile() -> Profile {
        let mut profile = Profile::single(
            "gps",
            "tcp-server://127.0.0.1:1".parse().unwrap(),
            "tcp-server://127.0.0.1:2".parse().unwrap(),
        );
        profile.workflows.push(Workflow {
            name: "poll".into(),
            autostart: false,
            repeat: Some(1),
            steps: vec![
                WorkflowStep::Send {
                    target: Target::Connection("a1".into()),
                    format: PayloadFormat::Text,
                    payload: "x".into(),
                },
                WorkflowStep::Send {
                    target: Target::Connection("b1".into()),
                    format: PayloadFormat::Text,
                    payload: "y".into(),
                },
                WorkflowStep::Send {
                    target: Target::Both,
                    format: PayloadFormat::Text,
                    payload: "z".into(),
                },
            ],
        });
        profile
    }

    #[test]
    fn renaming_rewrites_matching_workflow_targets_only() {
        let mut profile = profile();
        profile.rename_connection("a1", " modem ").unwrap();
        let ids: Vec<String> = profile
            .connection_ids()
            .into_iter()
            .map(|id| id.name)
            .collect();
        assert_eq!(ids, ["modem", "b1"]);
        let targets: Vec<Target> = profile.workflows[0]
            .steps
            .iter()
            .filter_map(|step| match step {
                WorkflowStep::Send { target, .. } => Some(target.clone()),
                WorkflowStep::Wait { .. } => None,
            })
            .collect();
        assert_eq!(
            targets,
            [
                Target::Connection("modem".into()),
                Target::Connection("b1".into()),
                Target::Both
            ]
        );
        profile.validate().unwrap();
    }

    #[test]
    fn renaming_rejects_empty_reserved_duplicate_and_unknown_names() {
        let mut profile = profile();
        for name in ["", "  ", "A", "both", "b1"] {
            assert!(profile.rename_connection("a1", name).is_err(), "{name}");
        }
        assert!(profile.rename_connection("missing", "x").is_err());
        assert_eq!(profile, self::profile());
    }
}
