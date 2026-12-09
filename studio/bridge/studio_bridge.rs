//! AI Фото: the page bridge. Our file (studio/bridge/studio_bridge.rs), copied into
//! `apps/photocraft-web/src/` by `studio/build/prepare.py`; the upstream sources stay untouched.
//!
//! Installs `window.__photocraftNative` for the assistant panel (`studio/web/studio.js`):
//! - `call(method, paramsJson)` → a Promise of the reply as a JSON string. Requests travel the app's
//!   own control channel (`photocraft_ui_egui::control`), so the replies are exactly the desktop
//!   control server's.
//! - `open(name, bytes)` opens a file as a dropped one is.
//!
//! Saves: `takes(path, bytes)` asks the page's `window.STUDIO_SAVES(path, bytes)`; true means the page
//! keeps the file («Мои файлы» on the server) and nothing is downloaded.

use std::sync::mpsc::{Sender, TryRecvError};
use std::sync::{Arc, Mutex, PoisonError};

use photocraft_ui_egui::ControlRequest;
use wasm_bindgen::{JsCast as _, JsValue, closure::Closure};

/// How often a pending call checks for its reply.
const POLL_MS: i32 = 16;
/// The longest a call waits for its reply.
const TIMEOUT_MS: f64 = 120_000.0;
/// The largest file the page may open at once.
const MAX_OPEN_BYTES: u32 = 1 << 30;

type Inbox = Arc<Mutex<Vec<(String, Vec<u8>)>>>;

/// Whether the page took the save of `bytes` to `path`.
pub fn takes(path: &str, bytes: &[u8]) -> bool {
    let ask = js_sys::Function::new_with_args("path,bytes", "const s = window.STUDIO_SAVES; return !!(typeof s === 'function' && s(path, bytes));");
    ask.call2(&JsValue::NULL, &JsValue::from_str(path), &js_sys::Uint8Array::from(bytes).into()).ok().and_then(|v| v.as_bool()).unwrap_or(false)
}

async fn sleep(ms: i32) {
    let promise = js_sys::Promise::new(&mut |resolve, _| {
        if let Some(window) = web_sys::window() {
            let _ = window.set_timeout_with_callback_and_timeout_and_arguments_0(&resolve, ms);
        }
    });
    let _ = wasm_bindgen_futures::JsFuture::from(promise).await;
}

/// Installs `window.__photocraftNative`.
pub fn install(tx: Sender<ControlRequest>, ctx: egui::Context, inbox: Inbox) {
    let Some(window) = web_sys::window() else { return };
    let open_ctx = ctx.clone();
    let call = Closure::<dyn FnMut(String, String) -> js_sys::Promise>::new(move |method: String, params: String| {
        let params: serde_json::Value = if params.trim().is_empty() {
            serde_json::Value::Null
        } else {
            match serde_json::from_str(&params) {
                Ok(v) => v,
                Err(e) => return js_sys::Promise::reject(&JsValue::from_str(&format!("params are not valid JSON: {e}"))),
            }
        };
        let (req, rx) = ControlRequest::new(method, params);
        let dispatch = req.dispatch.clone();
        if tx.send(req).is_err() {
            return js_sys::Promise::reject(&JsValue::from_str("the editor is not running"));
        }
        ctx.request_repaint();
        let ctx = ctx.clone();
        wasm_bindgen_futures::future_to_promise(async move {
            let started = js_sys::Date::now();
            loop {
                match rx.try_recv() {
                    Ok(reply) => return Ok(JsValue::from_str(&reply.to_string())),
                    Err(TryRecvError::Disconnected) => return Err(JsValue::from_str("the editor dropped the request")),
                    Err(TryRecvError::Empty) => {}
                }
                if js_sys::Date::now() - started > TIMEOUT_MS {
                    return Err(JsValue::from_str(&dispatch.give_up()));
                }
                ctx.request_repaint();
                sleep(POLL_MS).await;
            }
        })
    });
    let open = Closure::<dyn FnMut(String, js_sys::Uint8Array) -> bool>::new(move |name: String, bytes: js_sys::Uint8Array| {
        if name.is_empty() || bytes.length() == 0 || bytes.length() > MAX_OPEN_BYTES {
            return false;
        }
        inbox.lock().unwrap_or_else(PoisonError::into_inner).push((name, bytes.to_vec()));
        open_ctx.request_repaint();
        true
    });
    let api = js_sys::Object::new();
    let _ = js_sys::Reflect::set(&api, &JsValue::from_str("call"), call.as_ref().unchecked_ref());
    let _ = js_sys::Reflect::set(&api, &JsValue::from_str("open"), open.as_ref().unchecked_ref());
    let _ = js_sys::Reflect::set(&window, &JsValue::from_str("__photocraftNative"), &api);
    // The page lives as long as the app: the closures are never dropped.
    call.forget();
    open.forget();
}
