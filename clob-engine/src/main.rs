//! Alvion's engine: it takes trades that traders signed on the website, and brings them to the vault on Ink.

mod error;
mod settlement;

use axum::{
    extract::{Path, State},
    http::StatusCode,
    response::{IntoResponse, Response},
    routing::{get, post},
    Json, Router,
};
use error::EngineError;
use serde::Serialize;
use settlement::api::{CloseRequest, PermitRequest, TradeRequest, WithdrawRequest};
use settlement::coins::{BuyRequest, LaunchRequest, SellRequest};
use settlement::{Deployment, Settlement};
use std::sync::Arc;

type App = Arc<Settlement>;

/// ENGINE_PORT may name another one.
const PORT: &str = "8080";

#[tokio::main]
async fn main() {
    let settlement = match start().await {
        Ok(settlement) => settlement,
        Err(e) => {
            eprintln!("❌ The engine could not start: {e}");
            std::process::exit(1);
        }
    };

    let app = Router::new()
        .route("/health", get(health))
        .route("/api/settlement", get(status))
        .route("/api/trade", post(trade))
        .route("/api/positions/{trader}", get(positions))
        .route("/api/settlement/close", post(close))
        .route("/api/settlement/permit", post(permit))
        .route("/api/settlement/withdraw", post(withdraw))
        .route("/api/coins/launch", post(launch_coin))
        .route("/api/coins/buy", post(buy_coin))
        .route("/api/coins/sell", post(sell_coin))
        // No CORS: browsers talk to the website, and only the website talks to the engine
        .with_state(settlement.clone());

    // Only the website talks to the engine, from the same machine
    let address = format!("127.0.0.1:{}", std::env::var("ENGINE_PORT").unwrap_or_else(|_| PORT.to_string()));
    let listener = match tokio::net::TcpListener::bind(&address).await {
        Ok(listener) => listener,
        Err(e) => {
            eprintln!("❌ Cannot listen on {address}: {e}. Is another engine running?");
            std::process::exit(1);
        }
    };
    println!("⚡ Engine listening on http://{address}");
    // Stops taking requests, and lets the ones that came in finish
    if let Err(e) = axum::serve(listener, app).with_graceful_shutdown(stop_signal()).await {
        eprintln!("❌ The server failed: {e}");
    }
    if !settlement.finish().await {
        eprintln!("❌ Stopped with transactions that were not sent. Those trades did not open or close");
        std::process::exit(1);
    }
    println!("Stopped. Every transaction was sent");
}

async fn start() -> Result<App, String> {
    let (deployment, file) = Deployment::load()?;
    println!(">> {} (chain {}), vault {}", deployment.chain_name, deployment.chain_id, deployment.vault);
    let settlement = Settlement::start(deployment, &file).await?;
    {
        let state = settlement.state.lock().unwrap();
        let s = &state.snapshot;
        println!("   Engine wallet: {} with {:.4} ETH for gas", settlement.chain.address, s.gas_eth);
        println!("   Vault: ${:.2}, of which ${:.2} is set aside for open trades", usd(s.vault_liquidity), usd(s.reserved));
        let mut markets: Vec<_> = s.markets.iter().collect();
        markets.sort_by_key(|(symbol, _)| symbol.as_str());
        for (symbol, m) in markets {
            let price = state.reports.current(symbol).map_or(0.0, |r| usd(r.price));
            let open = if m.is_active { "open" } else { "closed" };
            println!("   • {symbol:<5} ${price:.4}, up to {}x, bets up to ${:.0}, {open}", m.max_leverage, usd(m.max_margin_usdc));
        }
        if s.gas_eth == 0.0 {
            eprintln!("⚠️ The engine's wallet has no ETH, so no trade can go through until you send it some");
        }
    }
    Ok(settlement)
}

fn usd(units: u64) -> f64 {
    units as f64 / 1e6
}

async fn stop_signal() {
    use tokio::signal::unix::{signal, SignalKind};
    let mut terminate = signal(SignalKind::terminate()).expect("Failed to listen for SIGTERM");
    tokio::select! {
        _ = terminate.recv() => {}
        _ = tokio::signal::ctrl_c() => {}
    }
}

/// For monitoring: fails while trades can't go through.
async fn health(State(app): State<App>) -> (StatusCode, &'static str) {
    let state = app.state.lock().unwrap();
    if !state.is_state_fresh() {
        (StatusCode::SERVICE_UNAVAILABLE, "THE CHAIN CAN'T BE READ")
    } else if state.is_chain_late() {
        (StatusCode::SERVICE_UNAVAILABLE, "THE CHAIN'S CLOCK IS BEHIND")
    } else if !state.is_ready() {
        (StatusCode::SERVICE_UNAVAILABLE, "NO CURRENT PRICES. IS THE PRICE SERVICE RUNNING?")
    } else if state.snapshot.gas_eth == 0.0 {
        (StatusCode::SERVICE_UNAVAILABLE, "THE ENGINE'S WALLET HAS NO ETH FOR GAS")
    } else if !state.snapshot.solvency.0 {
        (StatusCode::SERVICE_UNAVAILABLE, "THE VAULT HOLDS LESS THAN IT OWES")
    } else {
        (StatusCode::OK, "OK")
    }
}

async fn status(State(app): State<App>) -> Json<serde_json::Value> {
    Json(app.status())
}

async fn positions(State(app): State<App>, Path(trader): Path<String>) -> Response {
    match trader.parse() {
        Ok(trader) => Json(serde_json::json!({ "success": true, "positions": app.positions(trader) })).into_response(),
        Err(_) => error_response(EngineError::refused("MALFORMED", format!("'{trader}' is not an address"))),
    }
}

async fn trade(State(app): State<App>, Json(request): Json<TradeRequest>) -> Response {
    respond(app.trade(request).await)
}

async fn close(State(app): State<App>, Json(request): Json<CloseRequest>) -> Response {
    respond(app.close(request).await)
}

async fn permit(State(app): State<App>, Json(request): Json<PermitRequest>) -> Response {
    respond(app.permit(request).await)
}

async fn withdraw(State(app): State<App>, Json(request): Json<WithdrawRequest>) -> Response {
    respond(app.withdraw(request).await)
}

async fn launch_coin(State(app): State<App>, Json(request): Json<LaunchRequest>) -> Response {
    respond(app.launch_coin(request).await)
}

async fn buy_coin(State(app): State<App>, Json(request): Json<BuyRequest>) -> Response {
    respond(app.buy_coin(request).await)
}

async fn sell_coin(State(app): State<App>, Json(request): Json<SellRequest>) -> Response {
    respond(app.sell_coin(request).await)
}

/// `{ success: true, ...result }`, or `{ success: false, error, error_code }`.
fn respond<T: Serialize>(result: Result<T, EngineError>) -> Response {
    let body = result.map(|value| serde_json::to_value(value).unwrap_or_default());
    match body {
        Ok(serde_json::Value::Object(mut fields)) => {
            fields.insert("success".into(), true.into());
            Json(fields).into_response()
        }
        Ok(_) => error_response(EngineError::Internal("the engine made an answer it can't send".into())),
        Err(e) => error_response(e),
    }
}

fn error_response(error: EngineError) -> Response {
    let body = serde_json::json!({ "success": false, "error": error.to_string(), "error_code": error.code() });
    (StatusCode::BAD_REQUEST, Json(body)).into_response()
}
