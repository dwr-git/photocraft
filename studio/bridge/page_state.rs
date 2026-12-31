//! AI Фото: что страница должна знать о редакторе. Наш файл (studio/bridge/page_state.rs), в исходный код его
//! кладёт studio/build/prepare.py.
use std::sync::atomic::{AtomicBool, Ordering};

static SAVE_AS: AtomicBool = AtomicBool::new(false);

/// Следующий файл отдаёт команда «Сохранить как» (`true`) или обычное «Сохранить».
pub fn set_save_as(on: bool) {
    SAVE_AS.store(on, Ordering::Relaxed);
}

/// Какая команда отдаёт файл; ответ действует на один файл.
pub fn take_save_as() -> bool {
    SAVE_AS.swap(false, Ordering::Relaxed)
}

/// Команды, которые страница может взять на себя: их результат точнее у нейросети в браузере.
const FOR_PAGE: [&str; 3] = ["layer.removeBackground", "select.subject", "paint.remove"];

type Ask = fn(&str, &str) -> bool;
static ASK: std::sync::OnceLock<Ask> = std::sync::OnceLock::new();

/// Как спросить страницу, возьмёт ли она команду (id, параметры в JSON).
pub fn set_ask(ask: Ask) {
    // Задаётся один раз при запуске страницы.
    let _ = ASK.set(ask);
}

/// Страница взяла команду: она сама пришлёт результат.
pub fn page_takes(id: &str, params: &serde_json::Value) -> bool {
    FOR_PAGE.contains(&id) && !photocraft_algo::segment::page_mask::present() && ASK.get().is_some_and(|ask| ask(id, &params.to_string()))
}

/// Маска главного объекта от страницы; `None` — убрать её.
pub fn subject_mask(mask: Option<(u32, u32, Vec<u8>)>) -> bool {
    match mask {
        Some((w, h, m)) => photocraft_algo::segment::page_mask::set(w, h, m),
        None => {
            photocraft_algo::segment::page_mask::clear();
            true
        }
    }
}

impl crate::PhotocraftApp {
    /// На месте документа — первый экран, и никакое окно его не закрывает: его рисует страница.
    pub fn page_home(&mut self) -> bool {
        self.home_screen_up() && !self.dialog_open()
    }

    /// Открыт ли хоть один документ (первый экран можно вызвать и поверх него).
    pub fn page_has_document(&self) -> bool {
        !self.session.documents().is_empty()
    }
}
