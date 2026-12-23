use super::{App, Clock, db, error::*, rand_str};
use rusqlite::{Connection, OptionalExtension, Row, params};
use serde::Serialize;
use std::{
    fs,
    path::{Path, PathBuf},
};

pub const CAP: u32 = 500;
pub const SESSION_AGE: i64 = 365 * 86400;
pub const ITEM_COLUMNS: &str =
    "id,title,video,width,height,duration,bytes,created,expires,feedback,
     (SELECT revision FROM guides WHERE item=items.id)";

#[derive(Debug, Clone, Serialize)]
pub struct Item {
    pub id: String,
    pub title: String,
    pub video: bool,
    pub width: u32,
    pub height: u32,
    pub duration: f64,
    pub bytes: u64,
    pub created: i64,
    pub expires: Option<i64>,
    pub feedback: bool,
    #[serde(skip_serializing_if = "Option::is_none", rename = "guideRevision")]
    pub guide_revision: Option<String>,
}

impl Item {
    pub fn read(r: &Row<'_>) -> rusqlite::Result<Self> {
        Ok(Self {
            id: r.get(0)?,
            title: r.get(1)?,
            video: r.get(2)?,
            width: r.get(3)?,
            height: r.get(4)?,
            duration: r.get(5)?,
            bytes: r.get(6)?,
            created: r.get(7)?,
            expires: r.get(8)?,
            feedback: r.get(9)?,
            guide_revision: r.get(10)?,
        })
    }
    pub fn filename(&self) -> &'static str {
        if self.video { "clip.mp4" } else { "shot.png" }
    }
}

pub fn open(root: &Path) -> anyhow::Result<Connection> {
    fs::create_dir_all(root.join("media"))?;
    fs::create_dir_all(root.join("projects"))?;
    fs::create_dir_all(root.join("work"))?;
    let conn = Connection::open(root.join("stillcut.sqlite3"))?;
    conn.busy_timeout(std::time::Duration::from_secs(5))?;
    conn.execute_batch(include_str!("schema.sql"))?;
    if !conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM pragma_table_info('items') WHERE name='feedback')",
        [],
        |r| r.get::<_, bool>(0),
    )? {
        conn.execute_batch("ALTER TABLE items ADD COLUMN feedback INTEGER NOT NULL DEFAULT 0;")?;
    }
    Ok(conn)
}

pub fn load(conn: &Connection, id: &str) -> Result<Item> {
    conn.query_row(
        &format!("SELECT {ITEM_COLUMNS} FROM items WHERE id=? AND (expires IS NULL OR expires>?)"),
        params![id, Clock::now()],
        Item::read,
    )
    .optional()?
    .ok_or_else(missing)
}

pub fn check_storage(conn: &Connection, app: &App, owner: &str, bytes: u64) -> Result<()> {
    capacity(conn, app, owner, bytes, true)
}
pub fn check_update(conn: &Connection, app: &App, owner: &str, bytes: u64) -> Result<()> {
    capacity(conn, app, owner, bytes, false)
}
pub fn usage(conn: &Connection, owner: &str, now: i64) -> Result<(u32, u64)> {
    Ok(conn.query_row(
        "SELECT COUNT(*),coalesce(sum(size),0) FROM (
            SELECT bytes+thumb+coalesce(length(guides.body),0) AS size
            FROM items LEFT JOIN guides ON guides.item=items.id
            WHERE owner=?1 AND (expires IS NULL OR expires>?2)
            UNION ALL SELECT bytes+thumb+length(CAST(doc AS BLOB)) FROM projects WHERE owner=?1
        )",
        params![owner, now],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?)
}
fn capacity(conn: &Connection, app: &App, owner: &str, bytes: u64, insert: bool) -> Result<()> {
    let (n, used) = usage(conn, owner, Clock::now())?;
    if (insert && n >= CAP) || used + bytes > app.cfg.max_library {
        return Err(bad(
            "Your library is full. Delete some captures and try again.",
        ));
    }
    let all: u64 = conn.query_row(
        "SELECT coalesce(sum(bytes+thumb),0)
        +(SELECT coalesce(sum(length(body)),0) FROM guides)
        +(SELECT coalesce(sum(bytes+thumb+length(CAST(doc AS BLOB))),0) FROM projects) FROM items",
        [],
        |r| r.get(0),
    )?;
    if all + bytes > app.cfg.max_storage {
        return Err(Error(
            axum::http::StatusCode::INSUFFICIENT_STORAGE,
            "The server is out of space. Contact its operator.",
        ));
    }
    Ok(())
}

pub fn valid_id(s: &str) -> bool {
    s.len() == 22
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

pub fn remove_files(data: &Path, id: &str) {
    if valid_id(id)
        && let Err(e) = fs::remove_dir_all(data.join("media").join(id))
        && e.kind() != std::io::ErrorKind::NotFound
    {
        eprintln!("Could not remove media: {e}");
    }
}

// Temporary processing and committed files share a filesystem so rename is atomic.
pub struct Work(pub PathBuf);
impl Work {
    pub async fn new(root: &Path) -> Result<Self> {
        let dir = root.join("work").join(rand_str::<16>());
        tokio::fs::create_dir(&dir).await?;
        Ok(Self(dir))
    }
}
impl Drop for Work {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

pub async fn maintain(app: &App, start: bool) -> Result<()> {
    let data = app.cfg.data.clone();
    db(app,move|conn|{
        let now=Clock::now();
        if start {
            for ent in fs::read_dir(data.join("work"))?.flatten(){
                if valid_id(&ent.file_name().to_string_lossy()){let _=fs::remove_dir_all(ent.path());}
            }
        }
        let tx=conn.transaction()?;
        tx.execute("DELETE FROM pairs WHERE expires<=?",[now])?;
        tx.execute("DELETE FROM sessions WHERE expires<=?",[now])?;
        tx.execute("DELETE FROM api_keys WHERE expires<=?",[now])?;
        tx.execute("DELETE FROM reports WHERE created<?",[now-90*86400])?;
        let stale=tx.prepare("SELECT id FROM items WHERE expires<=?")?.query_map([now],|r| r.get::<_,String>(0))?.collect::<rusqlite::Result<Vec<_>>>()?;
        tx.execute("DELETE FROM items WHERE expires<=?",[now])?;
        tx.execute("DELETE FROM owners WHERE NOT EXISTS (SELECT 1 FROM sessions WHERE owner=owners.id) AND NOT EXISTS (SELECT 1 FROM items WHERE owner=owners.id) AND NOT EXISTS(SELECT 1 FROM projects WHERE owner=owners.id) AND NOT EXISTS(SELECT 1 FROM api_keys WHERE owner=owners.id)",[])?;
        tx.commit()?;
        for id in stale {remove_files(&data,&id);}
        if start{
            for entry in fs::read_dir(data.join("projects"))?.flatten(){
                let id=entry.file_name().to_string_lossy().to_string();
                if valid_id(&id) && !conn.query_row("SELECT EXISTS(SELECT 1 FROM projects WHERE id=?)",[&id],|r|r.get::<_,bool>(0))? {let _=fs::remove_dir_all(entry.path());}
            }
            for ent in fs::read_dir(data.join("media"))?.flatten(){
                let id=ent.file_name().to_string_lossy().to_string();
                if valid_id(&id) && !conn.query_row("SELECT EXISTS(SELECT 1 FROM items WHERE id=?)",[&id],|r|r.get::<_,bool>(0))? {remove_files(&data,&id);}
            }
        }
        Ok(())
    }).await
}

pub fn cli(
    conn: &mut Connection,
    root: &Path,
    cmd: &str,
    arg: Option<String>,
) -> anyhow::Result<()> {
    match cmd {
        "reports" => {
            let mut rows = conn.prepare(
                "SELECT id,item,reason,detail,email,created FROM reports ORDER BY created DESC",
            )?;
            for row in rows.query_map([],|r|Ok(serde_json::json!({"receipt":r.get::<_,String>(0)?,"item":r.get::<_,String>(1)?,"reason":r.get::<_,String>(2)?,"details":r.get::<_,String>(3)?,"contact":r.get::<_,String>(4)?,"created":r.get::<_,i64>(5)?})))?{println!("{}",row?);}
        }
        "resolve" => {
            let receipt = arg.ok_or_else(|| anyhow::anyhow!("Provide the receipt ID"))?;
            anyhow::ensure!(
                conn.execute("DELETE FROM reports WHERE id=?", [receipt])? == 1,
                "Unknown receipt"
            );
            println!("Report closed.");
        }
        "remove" => {
            let item = arg
                .filter(|s| valid_id(s))
                .ok_or_else(|| anyhow::anyhow!("Provide the share ID"))?;
            anyhow::ensure!(
                conn.execute("DELETE FROM items WHERE id=?", [&item])? == 1,
                "Unknown item"
            );
            remove_files(root, &item);
            println!("Capture removed.");
        }
        _ => anyhow::bail!("Use stillcut [serve|reports|resolve RECEIPT|remove SHARE_ID]"),
    }
    Ok(())
}
