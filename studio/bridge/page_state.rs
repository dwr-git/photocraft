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
