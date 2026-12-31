//! AI Фото: маска главного объекта, которую посчитала страница (нейросеть в браузере, studio/web/smart-worker.js).
//! Пока она задана, «Объект» и «Удалить фон» берут её вместо собственного поиска. Наш файл
//! (studio/bridge/page_mask.rs), в исходный код его кладёт studio/build/prepare.py.
use std::sync::{Mutex, PoisonError};

use photocraft_geom::Rect;

use super::Region;

static MASK: Mutex<Option<(u32, u32, Vec<u8>)>> = Mutex::new(None);

/// Задать маску размера изображения (0 — фон, 255 — объект). `false`: размер не сходится.
pub fn set(width: u32, height: u32, mask: Vec<u8>) -> bool {
    let fits = (width as usize).checked_mul(height as usize) == Some(mask.len()) && !mask.is_empty();
    if fits {
        *MASK.lock().unwrap_or_else(PoisonError::into_inner) = Some((width, height, mask));
    }
    fits
}

/// Дальше снова собственный поиск редактора.
pub fn clear() {
    *MASK.lock().unwrap_or_else(PoisonError::into_inner) = None;
}

/// Задана ли маска.
pub fn present() -> bool {
    MASK.lock().unwrap_or_else(PoisonError::into_inner).is_some()
}

/// Объект внутри `area` (точки изображения, начало — его левый верхний угол). `None` — маски нет.
pub fn region(area: Rect) -> Option<Region> {
    let guard = MASK.lock().unwrap_or_else(PoisonError::into_inner);
    let (width, height, mask) = guard.as_ref()?;
    let (w, h) = (i32::try_from(*width).ok()?, i32::try_from(*height).ok()?);
    let bbox = area.intersect(&Rect::new(0, 0, w, h));
    if bbox.is_empty() {
        return None;
    }
    let mut out = Vec::with_capacity((bbox.width() as usize).saturating_mul(bbox.height() as usize));
    for y in bbox.y0..bbox.y1 {
        let row = (y as usize).saturating_mul(*width as usize);
        out.extend_from_slice(mask.get(row.saturating_add(bbox.x0 as usize)..row.saturating_add(bbox.x1 as usize))?);
    }
    super::trim_region(Region { bbox, mask: out })
}
