use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Kind {
    DailyTasks,
    Todos,
    SpecialDays,
}

// Pre-interactive M2 rows only carried the title. They may still fire before the first rebuild.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Item {
    pub title: String,
    #[serde(default)]
    pub kind: Option<Kind>,
    #[serde(default)]
    pub source_id: String,
    #[serde(default)]
    pub target_date: String,
    #[serde(default)]
    pub source_due_date: Option<String>,
}
impl From<&str> for Item {
    fn from(title: &str) -> Self {
        Self::plain(title.into())
    }
}
impl Item {
    pub fn plain(title: String) -> Self {
        Self {
            title,
            kind: None,
            source_id: String::new(),
            target_date: String::new(),
            source_due_date: None,
        }
    }
    #[cfg(any(target_os = "windows", test))]
    fn actionable(&self) -> bool {
        self.kind.is_some() && !self.source_id.is_empty() && !self.target_date.is_empty()
    }
}

#[derive(Clone, Debug, Serialize)]
pub struct MainAction {
    pub action: &'static str,
    pub target: Option<Item>,
}

#[cfg(any(target_os = "windows", test))]
#[derive(Debug, PartialEq, Eq)]
enum Verb {
    Details,
    Complete,
    Snooze,
}
#[cfg(any(target_os = "windows", test))]
const OPEN: &str = "kedado:v1:details";
#[cfg(any(target_os = "windows", test))]
const COMPLETE: &str = "kedado:v1:complete";
#[cfg(any(target_os = "windows", test))]
const SNOOZE: &str = "kedado:v1:snooze";

#[cfg(any(target_os = "windows", test))]
fn can_complete(items: &[Item]) -> bool {
    matches!(items,[one] if one.actionable()&&matches!(one.kind,Some(Kind::DailyTasks|Kind::Todos)))
}
#[cfg(any(target_os = "windows", test))]
fn parse(args: &str, items: &[Item]) -> Option<Verb> {
    match args {
        "" | OPEN => Some(Verb::Details),
        COMPLETE if can_complete(items) => Some(Verb::Complete),
        SNOOZE if !items.is_empty() => Some(Verb::Snooze),
        _ => None,
    }
}
#[cfg(any(target_os = "windows", test))]
fn escape(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for ch in text.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&apos;"),
            '\t' | '\r' | '\n' => out.push(ch),
            '\0'..='\u{1f}' | '\u{fffe}' | '\u{ffff}' => out.push('\u{fffd}'),
            _ => out.push(ch),
        }
    }
    out
}
#[cfg(any(target_os = "windows", test))]
fn button(label: &str, args: &str) -> String {
    format!(
        r#"<action content="{}" arguments="{}" activationType="foreground"/>"#,
        escape(label),
        escape(args)
    )
}
#[cfg(any(target_os = "windows", test))]
fn xml(title: &str, body: &str, items: &[Item]) -> String {
    // The callback owns its immutable snapshot. No database identifiers or titles in activation arguments.
    let mut buttons = String::new();
    if can_complete(items) {
        buttons.push_str(&button("完成打卡", COMPLETE));
    }
    buttons.push_str(&button("稍后提醒", SNOOZE));
    buttons.push_str(&button("查看详情", OPEN));
    format!(
        r#"<toast launch="{}" activationType="foreground"><visual><binding template="ToastGeneric"><text>{}</text><text>{}</text></binding></visual><actions>{}</actions></toast>"#,
        escape(OPEN),
        escape(title),
        escape(body),
        buttons
    )
}
#[cfg(any(target_os = "windows", test))]
fn main_action(verb: Verb, items: &[Item]) -> MainAction {
    let target = match items {
        [one] if one.actionable() => Some(one.clone()),
        _ => None,
    };
    MainAction {
        action: if verb == Verb::Complete {
            "complete"
        } else {
            "details"
        },
        target,
    }
}

#[cfg(target_os = "windows")]
mod winrt;
#[cfg(target_os = "windows")]
pub use winrt::show;

#[cfg(test)]
mod tests {
    use super::*;
    pub fn sample(kind: Kind) -> Item {
        Item {
            title: "读书".into(),
            kind: Some(kind),
            source_id: "s<&\"".into(),
            target_date: "2026-12-25".into(),
            source_due_date: None,
        }
    }
    #[test]
    fn strict_xml_escaping() {
        let text = "A & <B> \"假按钮\" '单引号'\0";
        let s = xml(
            text,
            "</text><action arguments=\"bad\"/>",
            &[sample(Kind::Todos)],
        );
        assert!(s.contains("A &amp; &lt;B&gt; &quot;假按钮&quot; &apos;单引号&apos;�"));
        assert!(s.contains("&lt;/text&gt;&lt;action arguments=&quot;bad&quot;/&gt;"));
        assert!(!s.contains("s<&"));
        assert!(
            button("a\"&", "x\" /><bad>'").contains("arguments=\"x&quot; /&gt;&lt;bad&gt;&apos;\"")
        );
        #[cfg(target_os = "windows")]
        winrt::validate_xml(&s).unwrap();
    }
    #[test]
    fn actions_depend_on_the_batch() {
        for kind in [Kind::DailyTasks, Kind::Todos, Kind::SpecialDays] {
            let one = sample(kind);
            let single = std::slice::from_ref(&one);
            let single_xml = xml("标题", "正文", single);
            assert_eq!(single_xml.contains("完成打卡"), kind != Kind::SpecialDays);
            assert_eq!(parse(COMPLETE, single).is_some(), kind != Kind::SpecialDays);
            assert_eq!(
                main_action(Verb::Details, single).target.unwrap().kind,
                Some(kind)
            );
            let many = [one.clone(), one.clone()];
            let multi = xml("两个", "内容", &many);
            assert!(!multi.contains(COMPLETE));
            assert!(parse(COMPLETE, &many).is_none());
            assert!(main_action(Verb::Details, &many).target.is_none());
            for s in [multi, single_xml] {
                assert!(
                    s.contains("稍后提醒")
                        && s.contains("查看详情")
                        && s.contains("launch=\"kedado:v1:details\"")
                );
            }
        }
    }
    #[test]
    fn arguments_are_strict_and_legacy_payload_is_safe() {
        let item: Item = serde_json::from_str(r#"{"title":"旧版"}"#).unwrap();
        let items = [item];
        assert_eq!(parse(OPEN, &items), Some(Verb::Details));
        assert_eq!(parse("", &items), Some(Verb::Details));
        assert_eq!(parse(SNOOZE, &items), Some(Verb::Snooze));
        assert_eq!(parse(COMPLETE, &items), None);
        assert_eq!(parse("kedado:v1:details&action=complete", &items), None);
        assert!(main_action(Verb::Details, &items).target.is_none());
    }
}
