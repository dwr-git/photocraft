#!/usr/bin/env python3
"""Готовит исходный проект (PhotoCraft) к сборке AI Фото. Запускается перед trunk (packaging/web/package.sh).

Исходный код в репозитории лежит БЕЗ наших правок — ровно как в storytold/photocraft (ревизия в
studio/UPSTREAM). Всё, чем AI Фото отличается внутри редактора, — точечные замены ниже; они делаются в
рабочей копии на машине сборки. Обновление на свежий исходный проект: заменить дерево исходников, оставить
studio/, apps/photocraft-web-boot/ и .github/, запустить сборку. Если исходный проект изменил место,
которое мы правим, сборка остановится здесь и назовёт его.

Переводы интерфейса исходный проект берёт из отдельного хранилища (storytold/craft-i18n, ревизия в
craft-i18n.rev); его копия передаётся переменной CRAFT_I18N_DIR — в ней меняется название программы и
добавляются наши строки перевода (studio/i18n/ru-extra.tsv), которых там нет.

Повторный запуск ничего не портит: сделанная замена распознаётся и пропускается.
"""
import os
import pathlib
import shutil
import sys

ROOT = pathlib.Path(__file__).resolve().parents[2]
NAME = 'AI Фото'
UPSTREAM_NAME = 'PhotoCraft'
# Адрес-метка: по нему страница (studio/web/studio.js) узнаёт «Все приложения» и уходит на homeUrl.
HOME_MARK = 'https://studio.invalid/home'
GATE = '#[cfg(not(target_arch = "wasm32"))]'
done = []


def stop(path, what, detail):
    sys.exit(f'prepare.py: {path}: «{what}» — {detail}. Исходный проект изменил это место: поправьте studio/build/prepare.py.')


def edit(path, old, new, what, count=1):
    p = ROOT / path
    s = p.read_text(encoding='utf-8')
    grows = old in new  # замена дописывает к старому тексту: сделана, если новый текст уже есть
    if (new in s) if grows else (old not in s and (not new or new in s)):
        done.append(f'= {what}')
        return
    if s.count(old) != count:
        stop(path, what, f'ожидалось {count} вхождений, найдено {s.count(old)}')
    p.write_text(s.replace(old, new), encoding='utf-8')
    done.append(f'+ {what}')


def ungate(path, *starts):
    """Убирает `#[cfg(not(target_arch = "wasm32"))]` перед строками, начинающимися (после отступа) с `starts`:
    канал управления редактором (тот, по которому работает помощник) исходный проект собирает только для
    настольной программы."""
    p = ROOT / path
    lines = p.read_text(encoding='utf-8').split('\n')
    for start in starts:
        hits = [i for i, l in enumerate(lines) if l.strip().startswith(start)]
        gated = [i for i in hits if i > 0 and lines[i - 1].strip() == GATE]
        if gated:
            for i in reversed(gated):
                del lines[i - 1]
            done.append(f'+ {path}: {start}')
        elif hits:
            done.append(f'= {path}: {start}')
        else:
            stop(path, start, 'строка не найдена')
    p.write_text('\n'.join(lines), encoding='utf-8')


# 1. Канал управления в браузере.
U = 'crates/ui-egui/src/'
ungate(U + 'lib.rs', 'pub mod control;', 'pub use control::{ControlRequest, ControlResponse};', 'control: Option<craft::automation::ControlChannel>,',
       'pub(crate) input_queued_for: Option<InputTarget>,')
edit(U + 'lib.rs', GATE + '\n#[derive(Clone, Copy, Debug, PartialEq, Eq)]\nstruct InputTarget {', '#[derive(Clone, Copy, Debug, PartialEq, Eq)]\nstruct InputTarget {',
     'цель ввода помощника')
ungate(U + 'app.rs', 'mod control;', 'control: None,', 'input_queued_for: None,', 'self.close_control();', 'self.withdraw_stale_input(ctx);')
ungate(U + 'app/frame.rs', 'self.drain_control(ctx);', 'let capture_unissued = self.poll_captures(ctx);', 'self.note_capture_pass(&ctx);',
       'if self.input_queued_for.is_some()', 'self.poll_input(&ctx);', 'self.issue_captures(&ctx);')
edit(U + 'app/frame.rs', '        #[cfg(target_arch = "wasm32")]\n        let capture_unissued = false;\n', '', 'снимки экрана по запросу')
ungate(U + 'dialogs.rs', 'if app.automation_input && crate::control::dialogs::is_save_answer(app, id) {')
edit(U + 'dialogs.rs', GATE + '\n    if app.automation_input\n        && let Some(authorize)', '    if app.automation_input\n        && let Some(authorize)',
     'подтверждение диалогов помощником')
edit(U + 'jobs_ui.rs', GATE + '\n    {\n        use craft::automation::control::result_reply;', '    {\n        use craft::automation::control::result_reply;',
     'ответ помощнику по окончании долгой операции')

# В браузере нет связи с внешними агентами (она только у настольной программы): в ui.inspect о ней — пусто.
edit(U + 'control/inspect.rs',
     """    let status = app.services.agent_link.as_ref().map(|link| link.status().clone()).unwrap_or_default();
    let switch = app.services.agent_switch.as_ref();
    let mut v = json!(status);
    if let Some(m) = v.as_object_mut() {
        m.insert("mcpFlag".into(), json!(switch.is_some_and(|s| s.mcp_flag())));
        m.insert("launcher".into(), json!(switch.is_some_and(|s| s.launcher())));
    }
    v
""",
     """    #[cfg(not(target_arch = "wasm32"))]
    {
        let status = app.services.agent_link.as_ref().map(|link| link.status().clone()).unwrap_or_default();
        let switch = app.services.agent_switch.as_ref();
        let mut v = json!(status);
        if let Some(m) = v.as_object_mut() {
            m.insert("mcpFlag".into(), json!(switch.is_some_and(|s| s.mcp_flag())));
            m.insert("launcher".into(), json!(switch.is_some_and(|s| s.launcher())));
        }
        v
    }
    #[cfg(target_arch = "wasm32")]
    {
        let _ = app;
        json!({})
    }
""", 'ui.inspect без связи с агентами')

# 2. Мост страницы: window.__photocraftNative (studio/bridge/studio_bridge.rs — наш файл).
W = 'apps/photocraft-web/src/'
shutil.copyfile(ROOT / 'studio/bridge/studio_bridge.rs', ROOT / W / 'studio_bridge.rs')
edit(W + 'main.rs', '#[cfg(target_arch = "wasm32")]\nmod web;', '#[cfg(target_arch = "wasm32")]\nmod studio_bridge;\n\n#[cfg(target_arch = "wasm32")]\nmod web;',
     'мост страницы')
edit(W + 'web.rs',
     'let mut app = PhotocraftApp::with_context(cc.egui_ctx.clone(), session, services);',
     'let (studio_tx, studio_rx) = std::sync::mpsc::channel();\n'
     '                    let mut app = PhotocraftApp::with_context(cc.egui_ctx.clone(), session, services).with_control(studio_rx);\n'
     '                    crate::studio_bridge::install(studio_tx, cc.egui_ctx.clone(), inbox.clone());',
     'помощник управляет редактором')
# 3. Сохранения отдаются странице («Мои файлы» на сервере), если она их берёт; остальное скачивается.
edit(W + 'web.rs',
     'fn download(path: &str, bytes: &[u8]) -> Result<(), String> {\n',
     'fn download(path: &str, bytes: &[u8]) -> Result<(), String> {\n'
     '    if crate::studio_bridge::takes(path, bytes) {\n        return Ok(());\n    }\n',
     'сохранения — странице')
edit(W + 'web.rs', 'write_unconfirmed: true,', 'write_unconfirmed: false,', 'сохранённый документ считается сохранённым')

# 3a. Картинки через буфер обмена компьютера: браузер отдаёт их только странице, она передаёт редактору.
edit(W + 'web.rs', '        cursor_pos: Some(cursor_pos),\n', '        cursor_pos: Some(cursor_pos),\n'
     '        clipboard_set_image: Some(Box::new(crate::studio_bridge::clipboard_set)),\n        clipboard_get_image: Some(Box::new(crate::studio_bridge::clipboard_get)),\n',
     'картинки через буфер обмена')

# 4. Наружу программа не ссылается: на стартовом экране — только «Все приложения».
edit(U + 'canvas/start_screen.rs',
     'fn links() -> [StartLink; 2] {\n    [\n        StartLink::command(tl!("Home"), Some(IconId::new("home")), "window.home").selected(true),\n'
     '        StartLink::url(tl!("Learn"), Some(IconId::new("sparkles")), crate::links::TUTORIALS),\n    ]',
     'fn links() -> [StartLink; 1] {\n    [StartLink::command(tl!("Home"), Some(IconId::new("home")), "window.home").selected(true)]',
     'стартовый экран без «Learn»')
s = (ROOT / U / 'canvas/start_screen.rs').read_text(encoding='utf-8')
if 'fn footer_links() -> [StartLink; 1]' not in s:
    a = s.find('fn footer_links() -> [StartLink; 3] {')
    b = s.find('\n}\n', a)
    if a < 0 or b < 0:
        stop(U + 'canvas/start_screen.rs', 'ссылки внизу стартового экрана', 'функция не найдена')
    s = s[:a] + 'fn footer_links() -> [StartLink; 1] {\n    [StartLink::url("Все приложения", Some(IconId::new("home")), crate::links::DISCORD)]' + s[b:]
    (ROOT / U / 'canvas/start_screen.rs').write_text(s, encoding='utf-8')
    done.append('+ «Все приложения» на стартовом экране')
for const, old in [('DISCORD', 'https://discord.gg/artcraft'), ('ARTCRAFT_WEBSITE', 'https://getartcraft.com'),
                   ('APP_PAGE', 'https://getartcraft.com/apps/photocraft'), ('TUTORIALS', 'https://getartcraft.com/tutorials'),
                   ('GITHUB', 'https://github.com/storytold/photocraft'), ('ISSUES', 'https://github.com/storytold/photocraft/issues')]:
    edit(U + 'links.rs', f'pub const {const}: &str = "{old}";', f'pub const {const}: &str = "{"https://studio.invalid/bug" if const == "ISSUES" else HOME_MARK}";', f'ссылка {const}')

# 4a. В «Справке» — «Все приложения» и «Сообщить о проблеме», без сайтов исходного проекта.
for row in ('("help.website", "PhotoCraft Website", &["Help"], None)', '("help.artcraftWebsite", "ArtCraft Website", &["Help"], None)', '("help.github", "PhotoCraft on GitHub", &["Help"], None)'):
    edit('crates/engine-core/src/shell_commands.rs', row, row.replace('&["Help"]', '&[]'), 'справка: ' + row.split('"')[1])

edit('crates/engine-core/src/shell_commands.rs', '"Join the ArtCraft Discord…"', '"Все приложения"', 'справка: «Все приложения»')

# 5. Значок в окне «О программе» и на стартовом экране — наш.
edit(U + 'panels/brand.rs', 'assets/app-icon/hicolor/128x128/apps/ai.storyteller.photocraft.png', 'assets/app-icon/ai-photo-mark-128.png', 'значок программы')

# 5a. Название программы в заголовках, окнах и сообщениях (имена файлов, ключи настроек и id не трогаем).
for path, old in [
    ('menus/native_menu.rs', 'pub const APP_NAME: &str = "PhotoCraft";'),
    ('app/framework.rs', 'AppInfo { id: "photocraft", name: "PhotoCraft",'),
    ('channel_titles.rs', 'let stable = "PhotoCraft";'),
    ('os_window.rs', 'LaunchIdentity::Stable => "PhotoCraft",'),
    ('dialogs/new_doc_ui.rs', '.app_name("PhotoCraft")'),
    ('dialogs/alerts.rs', 'const TITLE: &str = "PhotoCraft";'),
    ('dialogs/screen_picker.rs', 'ScreenColorPicker::new(&mut app.screen_pick, "PhotoCraft")'),
    ('file_open.rs', 'Alert::new("PhotoCraft", msg)'),
    ('prefs/prefs_ui/custom_rows.rs', 'RangeNotice { title: "PhotoCraft".into(),'),
]:
    edit(U + path, old, old.replace('"PhotoCraft"', f'"{NAME}"'), f'название: {path}', 2 if path == 'app/framework.rs' else 1)

# 5b. Щелчок «Перемещением» по фону снимал выбор со всех слоёв, и следующая кисть отвечала «слой не выбран».
# Выбираем слой под указателем (в том числе закреплённый фон).
edit(U + 'canvas/tools/move_tool.rs',
     '                    if !mods.shift {\n                        let _ = app.run("select.deselectLayers", json!({}));\n                    }',
     '                    if !mods.shift {\n                        let under = app.run("layer.pickAt", json!({"x": p[0], "y": p[1], "list": true})).ok().and_then(|v| v["layers"][0]["layer"].as_u64());\n'
     '                        let _ = match under {\n                            Some(id) => app.run("layer.select", json!({"layer": id, "mode": "replace"})),\n'
     '                            None => app.run("select.deselectLayers", json!({})),\n                        };\n                    }',
     'щелчок по фону выбирает фон')

# 5c. Отказы команд («command `…` is not available right now: no active layer») — по-русски и без имени команды.
edit(U + 'app/commands.rs', '    translated_refusal(error).unwrap_or_else(|| error.to_string())\n',
     '    if let Some((_, reason)) = error.rsplit_once(" is not available right now: ") {\n        let shown = tl!(reason);\n        if shown != reason {\n'
     '            return format!("Сейчас недоступно: {shown}");\n        }\n    }\n    translated_refusal(error).unwrap_or_else(|| error.to_string())\n', 'отказы команд по-русски')
edit(U + 'panels/status_bar.rs', 'StatusMessage::new(app.ui.status.clone())', 'StatusMessage::new(crate::app::refusal_status(&app.ui.status))', 'строка состояния по-русски')

# 5d. «Запомни как действие»: шаги, выполненные с этого места журнала, становятся действием (как если бы их записали).
_A = 'crates/engine-core/src/cmd/actions_cmds.rs'
edit(_A, 'fn stop(s: &mut Session, _p: &Value) -> Result<Value> {\n', '''/// AI Фото: `actions.fromJournal {name, from}` — a new action of the replayable steps run since journal entry
/// `from` (the session's `journalLength` when the work began), as if it had been recorded.
fn from_journal(s: &mut Session, p: &Value) -> Result<Value> {
    const CMD: &str = "actions.fromJournal";
    let name = p.get("name").and_then(Value::as_str).map(str::trim).filter(|n| !n.is_empty()).ok_or_else(|| bad(CMD, "missing \\"name\\""))?.to_string();
    if s.actions().list.actions().iter().any(|action| action.name == name) {
        return Err(bad(CMD, "an action with this name already exists"));
    }
    let from = p.get("from").and_then(Value::as_u64).and_then(|v| usize::try_from(v).ok()).unwrap_or(0).min(s.journal.len());
    if !s.journal.iter().skip(from).any(|(id, params)| recorded(id, params)) {
        return Err(bad(CMD, "nothing to save: no replayable steps since that point"));
    }
    record(s, &json!({ "name": name }))?;
    if let Some(target) = s.recording.target.as_mut() {
        target.0 = from;
    }
    stop(s, &json!({}))
}

fn stop(s: &mut Session, _p: &Value) -> Result<Value> {
'''.replace('\\\\"', '\\"'), '«Запомни как действие»: действие')
edit(_A, '        CommandSpec {\n            id: "actions.move",\n', '        CommandSpec {\n            id: "actions.fromJournal",\n            label: "New Action from Recent Steps",\n'
     '            menu: &[],\n            shortcut: None,\n            params: r##"{"name":str, "from":journal index=0} → {action, steps}"##,\n            enabled: always,\n'
     '            run: from_journal,\n            journal: false,\n        },\n        CommandSpec {\n            id: "actions.move",\n', '«Запомни как действие»: команда')
edit('crates/engine-core/src/inspect.rs', '        "active": s.active_index(),\n', '        "active": s.active_index(),\n        "journalLength": s.journal.len(),\n', '«Запомни как действие»: место в журнале')

# 5e. Новые документы и слои — сразу с русскими именами; строка фона — «Фон» (в файле имя прежнее, как ждут другие программы).
edit(U + 'app/files.rs', 'const UNTITLED: &str = "Untitled-1";', 'const UNTITLED: &str = "Без имени-1";', 'имя нового документа (1)')
edit('crates/engine-core/src/cmd/file_cmds/paths.rs', 'pub fn untitled_name(base: &str, taken: impl Fn(&str) -> bool) -> String {\n',
     'pub fn untitled_name(base: &str, taken: impl Fn(&str) -> bool) -> String {\n    let base = if base == "Untitled" { "Без имени" } else { base };\n', 'имя нового документа (2)')
edit('crates/engine-core/src/cmd/table/store/file_menu.rs', 'let name = p.get("name").and_then(Value::as_str).unwrap_or("Untitled").to_string();', 'let name = p.get("name").and_then(Value::as_str).unwrap_or("Без имени").to_string();', 'имя документа от помощника')
edit('crates/engine-core/src/cmd/edit_cmds.rs', 'Document::new("Untitled", photocraft_geom', 'Document::new("Без имени", photocraft_geom', 'имя документа из буфера')
edit('crates/engine-core/src/cmd/edit_menu_cmds/presets.rs', '    name == "Untitled" || ', '    name.starts_with("Без имени") || name == "Untitled" || ', 'имя кисти из нового документа')
edit('crates/doc/src/lib.rs', '    pub fn next_layer_name(&self, base: &str) -> String {\n', """    pub fn next_layer_name(&self, base: &str) -> String {
        let base = match base {
            "Layer" => "Слой",
            "Group" => "Группа",
            "Frame" => "Кадр",
            "Gradient Fill" => "Градиентная заливка",
            "Color Fill" => "Цветовая заливка",
            "Pattern Fill" => "Заливка узором",
            "Video Layer" => "Видеослой",
            other => other,
        };
""", 'имена слоёв (1)')
edit('crates/doc/src/lib.rs', 'layer.name.strip_prefix("Layer "))', 'layer.name.strip_prefix("Слой ").or_else(|| layer.name.strip_prefix("Layer ")))', 'имена слоёв (2)')
edit('crates/doc/src/lib.rs', 'format!("Layer {}", highest.unwrap_or(0)', 'format!("Слой {}", highest.unwrap_or(0)', 'имена слоёв (3)')
edit('crates/engine-core/src/cmd/extra_cmds.rs', 'map(|n| format!("Layer {n}")).find(|n| !taken.contains(n.as_str())).unwrap_or_else(|| "Layer".to_string())',
     'map(|n| format!("Слой {n}")).find(|n| !taken.contains(n.as_str())).unwrap_or_else(|| "Слой".to_string())', 'имена слоёв (4)')
edit('crates/engine-core/src/cmd/edit_cmds.rs', 'l.name = "Layer 0".into();', 'l.name = "Слой 0".into();', 'имена слоёв (5)')
edit(U + 'panels/layers_tree.rs', 'if index_row { tl!("Index").to_string() } else { l.name.clone() }', 'if index_row { tl!("Index").to_string() } else if doc.is_background(l.id) { tl!("Background").to_string() } else { l.name.clone() }', 'строка «Фон»')

# 5f. Файл сохранён на сервере под другим именем: документ получает это имя (`file.pageSaved`).
edit(_A, 'fn stop(s: &mut Session, _p: &Value) -> Result<Value> {\n', """/// AI Фото: `file.pageSaved {from, name}` — the page kept the document saved as `from` under `name`; the document takes that name.
fn page_saved(s: &mut Session, p: &Value) -> Result<Value> {
    const CMD: &str = "file.pageSaved";
    let text = |key: &str| p.get(key).and_then(Value::as_str).map(str::trim).filter(|n| !n.is_empty()).map(str::to_string);
    let (Some(from), Some(name)) = (text("from"), text("name")) else {
        return Err(bad(CMD, "\\"from\\" and \\"name\\" are required"));
    };
    let file = |path: &str| path.rsplit(['/', '\\\\']).next().unwrap_or(path).to_string();
    let found = s.documents().iter().find(|d| d.path.as_deref().map(file).is_some_and(|n| n == from) || d.doc.name == from).map(|d| d.doc.id);
    let Some(id) = found else {
        return Err(bad(CMD, "no such document"));
    };
    if let Some(d) = s.document_mut(id) {
        if d.path.is_some() {
            d.path = Some(name.clone());
        }
        std::sync::Arc::make_mut(d.doc_mut()).name.clone_from(&name);
    }
    Ok(json!({ "name": name }))
}

fn stop(s: &mut Session, _p: &Value) -> Result<Value> {
""", 'имя сохранённого файла: действие')
edit(_A, '        CommandSpec {\n            id: "actions.fromJournal",\n', '        CommandSpec {\n            id: "file.pageSaved",\n            label: "Saved by the Page",\n'
     '            menu: &[],\n            shortcut: None,\n            params: r##"{"from":str, "name":str} → {name}"##,\n            enabled: always,\n'
     '            run: page_saved,\n            journal: false,\n        },\n        CommandSpec {\n            id: "actions.fromJournal",\n', 'имя сохранённого файла: команда')

# 6. Переводы: название программы и наши строки, которых нет в общем каталоге.
i18n = os.environ.get('CRAFT_I18N_DIR', '')
cat = pathlib.Path(i18n) / 'locales/ru/photocraft.tsv' if i18n else None
if not cat or not cat.is_file():
    sys.exit('prepare.py: CRAFT_I18N_DIR не задан или в нём нет locales/ru/photocraft.tsv — без него интерфейс был бы английским.')


def rows(text):
    for line in text.split('\n'):
        if line.startswith('#') or line.count('\t') < 2:
            continue
        ctx, src, tr = line.split('\t', 2)
        yield ctx, src, tr


changed = added = 0
for f in (cat, cat.with_name('common.tsv')):
    if not f.is_file():
        continue
    lines = f.read_text(encoding='utf-8').split('\n')
    for i, line in enumerate(lines):
        if line.startswith('#') or line.count('\t') < 2:
            continue
        ctx, src, tr = line.split('\t', 2)
        if ctx == '@id' and src == 'help.discord':
            lines[i] = '\t'.join([ctx, src, 'Все приложения'])
            changed += 1
        elif 'Discord' in src and ctx == '':
            # Ссылка на сообщество исходного проекта у нас ведёт на главную страницу со всеми приложениями.
            tr = 'Все\\nприложения' if '\\n' in src else 'Все приложения'
            lines[i] = '\t'.join([ctx, src, tr])
            changed += 1
        elif (ctx, src) == ('', 'Patterns'):
            lines[i] = '\t'.join([ctx, src, 'Узоры'])  # «Паттерны» не помещались во вкладку
            changed += 1
        elif UPSTREAM_NAME in tr:
            lines[i] = '\t'.join([ctx, src, tr.replace(UPSTREAM_NAME, NAME)])
            changed += 1
    if f == cat:
        have = {(c, s) for c, s, _ in rows('\n'.join(lines))}
        common = cat.with_name('common.tsv')
        if common.is_file():
            have |= {(c, s) for c, s, _ in rows(common.read_text(encoding='utf-8'))}
        extra = [(c, s, t.replace(UPSTREAM_NAME, NAME)) for c, s, t in rows((ROOT / 'studio/i18n/ru-extra.tsv').read_text(encoding='utf-8'))
                 if t and (c, s) not in have]
        extra += [e for e in [('', UPSTREAM_NAME, NAME)] if (e[0], e[1]) not in have and e[:2] not in {x[:2] for x in extra}]
        if extra:
            while lines and lines[-1] == '':
                lines.pop()
            lines += ['\t'.join(e) for e in extra] + ['']
            added = len(extra)
    f.write_text('\n'.join(lines), encoding='utf-8')
done.append(f'+ переводы: название в {changed} строках, добавлено наших строк: {added}')

# Правые панели чуть шире: русские названия вкладок («Образцы», «Градиенты») помещаются целиком.
edit('crates/ui-egui/src/panels/registry.rs', 'SplitSize::Ratio(0.8), canvas, Node::dock(DockEdge::End', 'SplitSize::Ratio(0.75), canvas, Node::dock(DockEdge::End', 'ширина правых панелей')

# Предупреждения при открытии и сохранении файлов: в исходнике они только на английском.
WARN = {
    'free-form text metadata is not supported by PSD/PSB; it will be dropped': 'текстовые пометки исходного файла в PSD не записываются, на изображение это не влияет',
    'free-form text metadata is not supported by PDF; it will be dropped': 'текстовые пометки исходного файла в PDF не записываются, на изображение это не влияет',
    'text metadata not supported; it will be dropped': 'текстовые пометки исходного файла не записаны',
    'text metadata is not supported by the palette PNG exporter; it will be dropped': 'текстовые пометки исходного файла не записаны',
    'XMP metadata is not supported by the palette PNG exporter; it will be dropped': 'сведения XMP не записаны',
    'ICC profile not supported; it will be dropped': 'цветовой профиль в этот формат не записывается',
    'EXIF not supported; it will be dropped': 'сведения камеры (EXIF) в этот формат не записываются',
    'XMP not supported; it will be dropped': 'сведения XMP в этот формат не записываются',
    'resolution (DPI) not supported; it will be dropped': 'разрешение (DPI) в этот формат не записывается',
    'resolution (DPI) omitted because this format stores it in EXIF': 'разрешение (DPI) не записано: в этом формате оно хранится в EXIF',
    '{count} layer(s) flattened; layers, masks and blend modes are not kept': 'слои сведены в один ({count}): слои, маски и режимы наложения в этом формате не хранятся',
    'transparency composited over white for {format:?}': 'прозрачные места стали белыми: {format:?} не хранит прозрачность',
    'CMYK converted to sRGB for {format:?} through the document\'s colour profile': 'CMYK переведён в sRGB для {format:?}',
    'colours converted to sRGB; {format:?} can\'t embed the document\'s colour profile': 'цвета переведены в sRGB: {format:?} не хранит цветовой профиль',
    'colours converted to sGray; {format:?} can\'t embed the document\'s colour profile': 'цвета переведены в оттенки серого: {format:?} не хранит цветовой профиль',
    'document exceeds 30000 px; written as PSB': 'документ больше 30 000 пикселей и записан в формате PSB',
    'only 56 channels fit in PSD; the rest were dropped': 'в PSD помещается 56 каналов, остальные не записаны',
    'the linked smart object {name} was embedded (PSD export keeps no external links)': 'связанный смарт-объект {name} встроен в файл',
    'image preview not saved: {e}': 'миниатюра не записана: {e}',
    'font \'{font}\' is not installed; text may render using a fallback face': 'шрифта «{font}» здесь нет, текст может выглядеть иначе',
    'PDF exported {} artboards as {} pages; vector/text layers on artboards are rasterised': 'монтажных областей: {}, страниц в PDF: {}; текст и фигуры в них записаны картинкой',
    'PDF page {page_number}: a font could not be used and was substituted, so text may look different': 'страница PDF {page_number}: шрифт заменён, текст может выглядеть иначе',
    'PDF page {page_number}: an image could not be decoded and is missing': 'страница PDF {page_number}: одна из картинок не прочиталась',
    'PDF text uses fonts embedded in the PDF; it may change font when edited or reopened': 'текст использует шрифты из самого PDF; при правке шрифт может измениться',
    'SVG: the text needs a font and none is installed, so it was dropped': 'SVG: для текста нет шрифта, текст пропущен',
    'SVG: nothing to draw (an empty drawing)': 'SVG: рисунок пуст',
}
left = dict(WARN)
for src in sorted((ROOT / 'crates').glob('*/src/**/*.rs')):
    text = src.read_text(encoding='utf-8')
    new = text
    for en, ru in WARN.items():
        if f'"{en}"' in new:
            new = new.replace(f'"{en}"', f'"{ru}"')
            left.pop(en, None)
    if new != text:
        src.write_text(new, encoding='utf-8')
if left:
    stop('crates/*/src', 'предупреждения о файлах', f'не найдены: {list(left)}')
done.append(f'+ предупреждения о файлах по-русски: {len(WARN)}')

# Страница знает, показан ли первый экран (рисует его сама, модуль Start в studio/web/studio.js) и какой командой сохраняют.
shutil.copyfile(ROOT / 'studio/bridge/page_state.rs', ROOT / 'crates/ui-egui/src/page_state.rs')
edit('crates/ui-egui/src/lib.rs', 'pub mod theme;\n', 'pub mod page_state;\npub mod theme;\n', 'состояние для страницы: модуль')
edit('crates/ui-egui/src/app/files.rs', '        if let Some(path) = path {\n            return self.save_to(path, choices);\n        }\n        let st = self.session.active().ok_or("no document")?;\n', """        if let Some(path) = path {
            return self.save_to(path, choices);
        }
        crate::page_state::set_save_as(!from_save);
        let st = self.session.active().ok_or("no document")?;
""", '«Сохранить как» отличается от «Сохранить»')
edit('apps/photocraft-web/src/web.rs', '    fn logic(&mut self, ctx: &egui::Context, frame: &mut eframe::Frame) {\n', """    fn logic(&mut self, ctx: &egui::Context, frame: &mut eframe::Frame) {
        // Первый экран рисует страница: ей нужно знать, когда он на месте документа.
        let home = match (self.app.page_home(), self.app.page_has_document()) {
            (false, _) => "",
            (true, false) => "empty",
            (true, true) => "over",
        };
        if let Some(html) = eframe::web_sys::window().and_then(|w| w.document()).and_then(|d| d.document_element())
            && html.get_attribute("data-editor-home").as_deref() != Some(home)
        {
            let _ = html.set_attribute("data-editor-home", home);
        }
""", 'первый экран — у страницы')

# «Удалить фон», «Объект» и инструмент «Удаление»: страница считает их нейросетью (studio/web/smart-worker.js).
shutil.copyfile(ROOT / 'studio/bridge/page_mask.rs', ROOT / 'crates/algo/src/segment/page_mask.rs')
edit('crates/algo/src/segment.rs', 'pub mod maxflow;\n', 'pub mod maxflow;\npub mod page_mask;\n', 'маска объекта от страницы: модуль')
edit('crates/algo/src/segment/subject.rs', '    let step = super::scale_for(canvas, WORK_PX);\n    let img = sampler.rgb_scaled(canvas, step);\n    let (w, h) = (img.w, img.h);\n    let sal = saliency(&img);\n',
     """    if super::page_mask::present() {
        return Ok(super::page_mask::region(canvas));
    }
    let step = super::scale_for(canvas, WORK_PX);
    let img = sampler.rgb_scaled(canvas, step);
    let (w, h) = (img.w, img.h);
    let sal = saliency(&img);
""", 'маска объекта от страницы')
edit('crates/engine-core/src/cmd/smartselect_cmds.rs', '    let hit = c.target == target && c.doc', '    let hit = !photocraft_algo::segment::page_mask::present() && c.target == target && c.doc', 'маска объекта важнее прошлого результата')
edit('crates/ui-egui/src/app/commands.rs', '    fn run_command_typed(&mut self, id: &str, params: Value) -> EngineResult<Value> {\n', """    fn run_command_typed(&mut self, id: &str, params: Value) -> EngineResult<Value> {
        if !self.automation_input && crate::page_state::page_takes(id, &params) {
            return Ok(Value::Null);
        }
""", 'команды, которые берёт страница')

# Домик в наших программах — выход в панель управления (он вверху справа, в панели помощника). Кнопка первого экрана
# слева получает другой значок: «открыть или создать».
(ROOT / 'assets/icons/house.svg').write_text("""<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
  <rect x="3.5" y="3.5" width="17" height="17" rx="3.5" />
  <path d="M12 8.5v7M8.5 12h7" />
</svg>
""", encoding='utf-8')
done.append('+ значок первого экрана')
edit('crates/ui-egui/src/panels/options_bar.rs', 'let home = BarHome::new(tl!("Home").to_owned(), Bind::given(props.home_on)).enabled(props.home_enabled).show(ui);',
     """let home = craft::ui::buttons::ToggleButton::new("Открыть или создать", Bind::given(props.home_on))
            .icon(craft::ui::primitives::IconSpec::svg(craft::behavior::IconId::new("house")))
            .icon_only()
            .tooltip("Первый экран: открыть или создать")
            .enabled(props.home_enabled)
            .show(ui);""", 'кнопка первого экрана')
edit('crates/ui-egui/src/panels/options_bar.rs', 'use craft::ui::bars::{Bar, BarCommands, BarHome, BarKind, BarOutput, BarTool};', 'use craft::ui::bars::{Bar, BarCommands, BarKind, BarOutput, BarTool};', 'кнопка первого экрана: импорт')

# === Фирменная тема внутри редактора ===

# Фирменная тема внутри редактора (studio/bridge/dwr_theme.rs, один на все наши программы): тёмная тема получает
# графитовые поверхности и приглушённый фиолетовый акцент, пока на странице выбрана «Фирменная».
U = 'crates/ui-egui/src/'
shutil.copyfile(ROOT / 'studio/bridge/dwr_theme.rs', ROOT / U / 'dwr_theme.rs')
edit(U + 'lib.rs', 'pub mod theme;\n', 'pub mod theme;\npub mod dwr_theme;\n', 'фирменная тема: модуль')
PAGE_BRAND = 'eframe::web_sys::window().and_then(|w| w.document()).and_then(|d| d.document_element()).is_some_and(|e| e.class_name().split_whitespace().any(|c| c == "studio-brand"))'


def brand_tokens(path, keep=(), **kinds):
    """Метод Tokens::brand(): каждое поле-цвет перекрашивается само (auto), кроме перечисленных."""
    s = (ROOT / path).read_text(encoding='utf-8')
    body = s.split('pub struct Tokens {', 1)[1].split('\n}', 1)[0]
    fields = [l.split(':')[0].replace('pub', '').strip() for l in body.splitlines() if l.strip().startswith('pub ') and l.strip().endswith(': Color32,')]
    how = {f: k for k, fs in kinds.items() for f in fs}
    lost = [f for f in list(how) + list(keep) if f not in fields]
    if lost or len(fields) < 15:
        stop(path, 'фирменная тема: цвета', f'нет полей: {lost}, всего {len(fields)}')
    fixed = {'solid': 'crate::dwr_theme::VIOLET', 'hover': 'crate::dwr_theme::VIOLET_HOVER', 'white': 'Color32::WHITE', 'ink': 'Color32::from_rgb(0x16, 0x12, 0x28)'}
    rows = ''.join(f'            {f}: ' + (fixed.get(how.get(f)) or f'crate::dwr_theme::{how.get(f, "auto")}(self.{f})') + ',\n' for f in fields if f not in keep)
    (ROOT / path).write_text(s + f"""
impl Tokens {{
    /// Эти же цвета в фирменной теме (crate::dwr_theme).
    pub(crate) fn brand(self) -> Self {{
        Tokens {{
{rows}            ..self
        }}
    }}
}}
""", encoding='utf-8')
    done.append(f'+ фирменная тема: {len(fields)} цветов')


# Цвета, от которых зависит чтение графиков и кнопка закрытия окна, прежние.
brand_tokens(U + 'theme.rs', keep=('canvas', 'histogram_bg', 'caption_close', 'caption_close_text', 'scrim', 'shadow'), solid=('primary_bg',), hover=('accent',), white=('primary_text',), soft=('accent_soft', 'row_selected'), accent=('accent_border', 'accent_text'))
edit(U + 'theme.rs', '    fn from(palette: Palette) -> Self {\n        let (id, _) = palette.theme();\n', """    fn from(palette: Palette) -> Self {
        let (id, _) = palette.theme();
        // Фирменная тема (crate::dwr_theme) показывается на месте Pro (Dark).
        if palette == Palette::Pro
            && crate::dwr_theme::on()
            && let Some(def) = crate::dwr_theme::theme(id)
        {
            return AppTheme { id: def.id.clone(), tokens: Tokens::for_palette(palette).brand(), library: Some(def) };
        }
""", 'фирменная тема вместо Pro')
edit(U + 'app/prefs.rs', '    pub(crate) fn apply_theme(', """    /// Страница сменила фирменную тему на обычную или обратно.
    pub fn brand_changed(&mut self, ctx: &egui::Context) {
        crate::prefs_ui::show_selected_theme(self, ctx);
        ctx.request_repaint();
    }

    pub(crate) fn apply_theme(""", 'фирменная тема: смена')
edit(W + 'web.rs', '        photocraft_ui_egui::touch_twins::drop_twins(ctx, raw_input);\n', '        photocraft_ui_egui::touch_twins::drop_twins(ctx, raw_input);\n        if photocraft_ui_egui::dwr_theme::set(' + PAGE_BRAND + ') {\n            self.app.brand_changed(ctx);\n        }\n', 'фирменная тема: со страницы')

print('prepare.py:', NAME)
for d in done:
    print('  ', d)
