use acut_core::{probe_media, Actor, Command};
use acut_server::DEFAULT_PORT;
use clap::{Parser, Subcommand};
use serde_json::json;

#[derive(Parser)]
#[command(name = "acut-cli", about = "Control a live A-Cut Desktop session or probe media")]
struct Cli {
    #[arg(long, default_value_t = format!("http://127.0.0.1:{}", DEFAULT_PORT))]
    server: String,

    #[command(subcommand)]
    cmd: SubCmd,
}

#[derive(Subcommand)]
enum SubCmd {
    /// Check connection to the live A-Cut Desktop engine
    Status,
    /// Print full JSON state of the open project
    State,
    /// Probe a local media file directly using ffprobe
    Probe { path: String },
    /// Import a local media file into the live A-Cut Desktop project
    Import {
        path: String,
        #[arg(long, default_value_t = true)]
        add: bool,
    },
    /// Dispatch any raw Command JSON object to the live project
    Dispatch { json_payload: String },
    /// Roll back the most recent AI edit or batch
    UndoAi,
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let cli = Cli::parse();
    let http = reqwest::Client::new();

    match cli.cmd {
        SubCmd::Status => {
            let res: serde_json::Value = http
                .get(format!("{}/health", cli.server))
                .send()
                .await?
                .json()
                .await?;
            println!("{}", serde_json::to_string_pretty(&res)?);
        }
        SubCmd::State => {
            let res: serde_json::Value = http
                .get(format!("{}/api/state", cli.server))
                .send()
                .await?
                .json()
                .await?;
            println!("{}", serde_json::to_string_pretty(&res)?);
        }
        SubCmd::Probe { path } => {
            let asset = probe_media(&path)?;
            println!("{}", serde_json::to_string_pretty(&asset)?);
        }
        SubCmd::Import { path, add } => {
            let res: serde_json::Value = http
                .post(format!("{}/api/import", cli.server))
                .json(&json!({
                    "path": path,
                    "add_to_timeline": add,
                    "actor": Actor::Ai { client: Some("cli".into()) }
                }))
                .send()
                .await?
                .json()
                .await?;
            println!("{}", serde_json::to_string_pretty(&res)?);
        }
        SubCmd::Dispatch { json_payload } => {
            let cmd: Command = serde_json::from_str(&json_payload)?;
            let res: serde_json::Value = http
                .post(format!("{}/api/dispatch", cli.server))
                .json(&json!({
                    "actor": Actor::Ai { client: Some("cli".into()) },
                    "command": cmd
                }))
                .send()
                .await?
                .json()
                .await?;
            println!("{}", serde_json::to_string_pretty(&res)?);
        }
        SubCmd::UndoAi => {
            let res: serde_json::Value = http
                .post(format!("{}/api/dispatch", cli.server))
                .json(&json!({
                    "actor": Actor::Human,
                    "command": Command::UndoLastAiAction
                }))
                .send()
                .await?
                .json()
                .await?;
            println!("{}", serde_json::to_string_pretty(&res)?);
        }
    }

    Ok(())
}
