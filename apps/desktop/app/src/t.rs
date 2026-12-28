//! Every text of the app: English, German, Spanish.
//!
//! `t::today()` is the text in the chosen language. A missing translation does
//! not compile. Words follow the web app (`apps/frontend/public/locales`).

use std::sync::atomic::{AtomicUsize, Ordering};

use chrono::{Locale, NaiveDate};

static LANGUAGE: AtomicUsize = AtomicUsize::new(0);

pub const LANGUAGES: [(&str, &str); 3] = [("en", "English"), ("de", "Deutsch"), ("es", "Español")];

/// Takes a code like `de` or `de_DE.UTF-8`; anything unknown is English.
pub fn set_language(code: &str) {
    let index = LANGUAGES
        .iter()
        .position(|(language, _)| code.to_lowercase().starts_with(language))
        .unwrap_or(0);
    LANGUAGE.store(index, Ordering::Relaxed);
}

pub fn language() -> &'static str {
    LANGUAGES[LANGUAGE.load(Ordering::Relaxed)].0
}

/// The language of the computer.
pub fn system_language() -> String {
    ["LC_ALL", "LC_MESSAGES", "LANG"]
        .iter()
        .filter_map(|name| std::env::var(name).ok())
        .find(|value| !value.is_empty())
        .unwrap_or_default()
}

fn locale() -> Locale {
    [Locale::en_GB, Locale::de_DE, Locale::es_ES][LANGUAGE.load(Ordering::Relaxed)]
}

/// A date in words, by a pattern for each language.
fn date(day: NaiveDate, patterns: [&str; 3]) -> String {
    let text = day
        .format_localized(patterns[LANGUAGE.load(Ordering::Relaxed)], locale())
        .to_string();
    let mut letters = text.chars();
    letters
        .next()
        .map(|first| first.to_uppercase().collect::<String>() + letters.as_str())
        .unwrap_or_default()
}

/// Mo., 28. Dez.
pub fn short_date(day: NaiveDate) -> String {
    date(day, ["%a, %-d %b", "%a, %-d. %b", "%a, %-d %b"])
}

/// Montag, 28. Dezember 2026
pub fn long_date(day: NaiveDate) -> String {
    date(
        day,
        ["%A, %-d %B %Y", "%A, %-d. %B %Y", "%A, %-d de %B de %Y"],
    )
}

/// 28.12.2026
pub fn numbers(day: NaiveDate) -> String {
    date(day, ["%d/%m/%Y", "%d.%m.%Y", "%d/%m/%Y"])
}

pub fn month(day: NaiveDate) -> String {
    date(day, ["%B %Y", "%B %Y", "%B de %Y"])
}

pub fn weekday(day: NaiveDate) -> String {
    let name = date(day, ["%a", "%a", "%a"]);
    name.trim_end_matches('.').to_owned()
}

/// Replaces `{name}` in a text.
pub fn fill(text: &str, name: &str, value: impl std::fmt::Display) -> String {
    text.replace(&format!("{{{name}}}"), &value.to_string())
}

macro_rules! texts {
    ($($name:ident: $en:literal, $de:literal, $es:literal;)*) => {
        $(pub fn $name() -> &'static str {
            [$en, $de, $es][LANGUAGE.load(Ordering::Relaxed)]
        })*

        #[cfg(test)]
        const ALL: &[(&str, [&str; 3])] = &[$((stringify!($name), [$en, $de, $es])),*];
    };
}

texts! {
    calendar: "Calendar", "Kalender", "Calendario";
    tasks: "To-dos", "Aufgaben", "Tareas";
    settings: "Settings", "Einstellungen", "Ajustes";
    today: "Today", "Heute", "Hoy";
    tomorrow: "Tomorrow", "Morgen", "Mañana";
    yesterday: "Yesterday", "Gestern", "Ayer";
    day: "Day", "Tag", "Día";
    week: "Week", "Woche", "Semana";
    month_view: "Month", "Monat", "Mes";
    week_number: "Week {number}", "Woche {number}", "Semana {number}";
    more: "+{count} more", "+{count} weitere", "+{count} más";
    calendars: "Calendars", "Kalender", "Calendarios";
    projects: "Projects", "Projekte", "Proyectos";
    my_day: "My Day", "Mein Tag", "Mi día";
    recommended: "Recommended", "Empfohlen", "Recomendadas";
    all_tasks: "All to-dos", "Alle Aufgaben", "Todas las tareas";
    inbox: "Inbox", "Eingang", "Bandeja de entrada";

    // Sign-in
    sign_in: "Sign in", "Anmelden", "Iniciar sesión";
    sign_in_hint: "Your day, readable only by you.", "Ihr Tag, nur für Sie lesbar.", "Su día, legible solo para usted.";
    email: "Email address", "E-Mail-Adresse", "Correo electrónico";
    password: "Password", "Passwort", "Contraseña";
    create_account: "Create an account", "Konto erstellen", "Crear una cuenta";
    forgot_password: "Forgot your password?", "Passwort vergessen?", "¿Olvidó su contraseña?";
    own_server: "Use another server", "Anderen Server verwenden", "Usar otro servidor";
    server_address: "Address of the web app", "Adresse der Web-App", "Dirección de la aplicación web";
    server_hint: "Only if you or someone you know runs a Plandera server. Leave it empty for plandera.com.", "Nur, wenn Sie oder jemand, den Sie kennen, einen eigenen Plandera-Server betreibt. Für plandera.com leer lassen.", "Solo si usted o alguien que conoce tiene un servidor de Plandera. Déjelo vacío para plandera.com.";
    server_invalid: "Enter an address that starts with https://.", "Geben Sie eine Adresse ein, die mit https:// beginnt.", "Escriba una dirección que empiece por https://.";
    server_not_found: "No Plandera server answers at this address.", "Unter dieser Adresse antwortet kein Plandera-Server.", "Ningún servidor de Plandera responde en esta dirección.";
    enter_both: "Enter your email address and your password.", "Geben Sie Ihre E-Mail-Adresse und Ihr Passwort ein.", "Escriba su correo electrónico y su contraseña.";
    wrong_login: "The email address or the password is wrong.", "Die E-Mail-Adresse oder das Passwort ist falsch.", "El correo electrónico o la contraseña no son correctos.";
    server_trouble: "The server answered with an error. Your entries may be out of date.", "Der Server hat mit einem Fehler geantwortet. Ihre Einträge sind vielleicht nicht aktuell.", "El servidor respondió con un error. Es posible que sus datos no estén actualizados.";
    already_open: "Plandera is already open.", "Plandera ist schon geöffnet.", "Plandera ya está abierta.";
    opening: "Opening your entries", "Ihre Einträge werden geöffnet", "Abriendo sus entradas";
    session_over: "You were signed out. Sign in again to go on; nothing was lost.", "Sie wurden abgemeldet. Melden Sie sich wieder an, um weiterzumachen; es ist nichts verloren gegangen.", "Se ha cerrado la sesión. Vuelva a entrar para continuar; no se ha perdido nada.";
    no_keychain: "This computer has no keychain that Plandera can use, so you will be asked for your password at every start.", "Plandera kann auf diesem Computer keinen Schlüsselbund verwenden. Deshalb werden Sie bei jedem Start nach Ihrem Passwort gefragt.", "Plandera no puede usar ningún llavero en este ordenador, así que le pedirá la contraseña en cada inicio.";

    // State and errors
    synced: "Up to date", "Alles aktuell", "Todo al día";
    syncing: "Updating", "Wird aktualisiert", "Actualizando";
    offline: "Offline", "Offline", "Sin conexión";
    offline_waiting: "Offline, {count} changes waiting", "Offline, {count} Änderungen warten", "Sin conexión, {count} cambios en espera";
    no_connection: "No connection to the server. Check your internet connection and try again.", "Keine Verbindung zum Server. Bitte prüfen Sie Ihre Internetverbindung und versuchen Sie es noch einmal.", "No hay conexión con el servidor. Compruebe su conexión a Internet e inténtelo de nuevo.";
    read_only: "Your account has no active subscription right now. You can read everything but change nothing.", "Ihr Konto hat gerade kein aktives Abo. Sie können alles lesen, aber nichts ändern.", "Su cuenta no tiene ahora una suscripción activa. Puede leerlo todo, pero no cambiar nada.";
    too_many: "Too many attempts. Wait a few minutes and try again.", "Zu viele Versuche. Warten Sie ein paar Minuten und versuchen Sie es dann noch einmal.", "Demasiados intentos. Espere unos minutos e inténtelo de nuevo.";
    save_failed: "Your change was not saved. Please try again.", "Ihre Änderung wurde nicht gespeichert. Bitte versuchen Sie es noch einmal.", "Su cambio no se ha guardado. Inténtelo de nuevo.";
    refused: "The server did not accept {count} of the changes you made offline.", "Der Server hat {count} Ihrer Offline-Änderungen nicht angenommen.", "El servidor no ha aceptado {count} de los cambios hechos sin conexión.";
    browser_failed: "The browser could not be opened.", "Der Browser konnte nicht geöffnet werden.", "No se ha podido abrir el navegador.";

    // To-dos
    add_task: "Add a to-do", "Aufgabe hinzufügen", "Añadir una tarea";
    add_task_hint: "#p5 priority, #d1h30m duration, #duetomorrow due, #day for My Day", "#p5 Priorität, #d1h30m Dauer, #duetomorrow fällig, #day für Mein Tag", "#p5 prioridad, #d1h30m duración, #duetomorrow vence, #day para Mi día";
    nothing_to_do: "Nothing to do here. Add a to-do above.", "Hier ist nichts zu tun. Oben können Sie eine Aufgabe hinzufügen.", "Aquí no hay nada que hacer. Arriba puede añadir una tarea.";
    nothing_recommended: "Nothing is waiting for you right now.", "Gerade wartet nichts auf Sie.", "Ahora mismo no hay nada pendiente.";
    drag_hint: "Drag a to-do into the calendar to plan it", "Zum Einplanen in den Kalender ziehen", "Arrastre tareas al calendario";
    tasks_beside: "To-dos beside the calendar", "Aufgaben neben dem Kalender", "Tareas junto al calendario";
    completed: "Completed ({count})", "Erledigt ({count})", "Completadas ({count})";
    search_projects: "Search projects", "Projekte suchen", "Buscar proyectos";
    no_project_found: "No project with this name.", "Kein Projekt mit diesem Namen.", "Ningún proyecto con este nombre.";
    new_project: "New project", "Neues Projekt", "Nuevo proyecto";
    edit_project: "Edit project", "Projekt bearbeiten", "Editar proyecto";
    parent_project: "Inside of", "Gehört zu", "Dentro de";
    no_parent: "No other project", "Keinem anderen Projekt", "Ningún otro proyecto";
    delete_project_question: "Delete this project? Its sub-projects are deleted too. The to-dos move to the inbox.", "Dieses Projekt löschen? Seine Unterprojekte werden mit gelöscht. Die Aufgaben kommen in den Eingang.", "¿Eliminar este proyecto? Sus subproyectos también se eliminan. Las tareas pasan a la bandeja de entrada.";
    edit_task: "Edit to-do", "Aufgabe bearbeiten", "Editar tarea";
    task: "To-do", "Aufgabe", "Tarea";
    project: "Project", "Projekt", "Proyecto";
    due: "Due", "Fällig", "Vence";
    no_date: "No date", "Kein Datum", "Sin fecha";
    impact: "Impact", "Auswirkung", "Impacto";
    urgency: "Urgency", "Dringlichkeit", "Urgencia";
    duration: "Duration", "Dauer", "Duración";
    duration_hint: "e.g. 1h30m", "z. B. 1h30m", "p. ej. 1h30m";
    duration_invalid: "Write the duration like 45m, 2h or 1h30m.", "Schreiben Sie die Dauer wie 45m, 2h oder 1h30m.", "Escriba la duración como 45m, 2h o 1h30m.";
    description: "Notes", "Notizen", "Notas";
    delete_task_question: "Delete this to-do?", "Diese Aufgabe löschen?", "¿Eliminar esta tarea?";
    delete_subtasks_question: "Delete this to-do with its sub-tasks?", "Diese Aufgabe mit ihren Unteraufgaben löschen?", "¿Eliminar esta tarea con sus subtareas?";
    not_set: "Not set", "Nicht festgelegt", "Sin definir";

    // Events
    new_event: "New event", "Neuer Termin", "Nuevo evento";
    edit_event: "Edit event", "Termin bearbeiten", "Editar evento";
    title: "Title", "Titel", "Título";
    untitled: "Untitled", "Ohne Titel", "Sin título";
    location: "Location", "Ort", "Lugar";
    all_day: "All day", "Ganztägig", "Todo el día";
    starts: "Starts", "Beginn", "Empieza";
    ends: "Ends", "Ende", "Termina";
    calendar_field: "Calendar", "Kalender", "Calendario";
    repeats: "Repeats", "Wiederholung", "Repetición";
    never: "Never", "Nie", "Nunca";
    daily: "Daily", "Täglich", "Cada día";
    weekly: "Weekly", "Wöchentlich", "Cada semana";
    biweekly: "Every two weeks", "Alle zwei Wochen", "Cada dos semanas";
    monthly: "Monthly", "Monatlich", "Cada mes";
    yearly: "Yearly", "Jährlich", "Cada año";
    repeat_until: "Repeats until", "Wiederholen bis", "Se repite hasta";
    no_end: "No end", "Kein Ende", "Sin fin";
    reminder: "Reminder", "Erinnerung", "Recordatorio";
    as_in_settings: "As in the settings", "Wie in den Einstellungen", "Como en los ajustes";
    no_reminder: "No reminder", "Keine Erinnerung", "Sin recordatorio";
    at_start: "At the start", "Zum Beginn", "Al empezar";
    on_the_day: "On the day", "Am selben Tag", "El mismo día";
    minutes_before: "{count} minutes before", "{count} Minuten vorher", "{count} minutos antes";
    one_hour_before: "1 hour before", "1 Stunde vorher", "1 hora antes";
    hours_before: "{count} hours before", "{count} Stunden vorher", "{count} horas antes";
    one_day_before: "1 day before", "1 Tag vorher", "1 día antes";
    days_before: "{count} days before", "{count} Tage vorher", "{count} días antes";
    time_invalid: "Write times like 9:30 or 14:00.", "Schreiben Sie Uhrzeiten wie 9:30 oder 14:00.", "Escriba las horas como 9:30 o 14:00.";
    end_before_start: "The end has to be after the start.", "Das Ende muss nach dem Beginn liegen.", "El final tiene que ser posterior al comienzo.";
    which_change: "Which dates should change?", "Welche Termine sollen sich ändern?", "¿Qué fechas quiere cambiar?";
    which_delete: "Which dates should be deleted?", "Welche Termine sollen gelöscht werden?", "¿Qué fechas quiere eliminar?";
    only_this: "Only this one", "Nur dieser", "Solo esta";
    this_and_future: "This and later ones", "Dieser und spätere", "Esta y las siguientes";
    whole_series: "All", "Alle", "Todas";
    delete_event_question: "Delete this event?", "Diesen Termin löschen?", "¿Eliminar este evento?";
    new_calendar: "New calendar", "Neuer Kalender", "Nuevo calendario";
    edit_calendar: "Edit calendar", "Kalender bearbeiten", "Editar calendario";
    delete_calendar_question: "Delete this calendar with all its events?", "Diesen Kalender mit allen Terminen löschen?", "¿Eliminar este calendario con todos sus eventos?";
    only_in_web: "Subscribed, shown only in the web app", "Abonniert, nur in der Web-App zu sehen", "Suscrito, solo se ve en la aplicación web";
    name: "Name", "Name", "Nombre";
    name_missing: "Enter a name.", "Geben Sie einen Namen ein.", "Escriba un nombre.";
    color: "Color", "Farbe", "Color";

    // Buttons
    save: "Save", "Speichern", "Guardar";
    cancel: "Cancel", "Abbrechen", "Cancelar";
    delete: "Delete", "Löschen", "Eliminar";

    // Settings
    account: "Account", "Konto", "Cuenta";
    open_web_app: "Open the web app", "Web-App öffnen", "Abrir la aplicación web";
    account_hint: "Password, recovery phrase, import and export are in the web app.", "Passwort, Wiederherstellungswörter, Import und Export finden Sie in der Web-App.", "La contraseña, la frase de recuperación, la importación y la exportación están en la aplicación web.";
    sign_out: "Sign out", "Abmelden", "Cerrar sesión";
    sign_out_question: "Sign out? Your entries stay on the server and are removed from this computer.", "Abmelden? Ihre Einträge bleiben auf dem Server und werden von diesem Computer entfernt.", "¿Cerrar sesión? Sus entradas siguen en el servidor y se quitan de este ordenador.";
    sign_out_loses: "Changes not sent yet are lost: {count}. Go online first to keep them.", "Noch nicht gesendete Änderungen gehen verloren: {count}. Stellen Sie zuerst eine Internetverbindung her, um sie zu behalten.", "Se pierden los cambios aún no enviados: {count}. Conéctese antes a Internet para conservarlos.";
    appearance: "Appearance", "Aussehen", "Aspecto";
    look: "Light or dark", "Hell oder dunkel", "Claro u oscuro";
    look_system: "Like the computer", "Wie der Computer", "Como el ordenador";
    look_light: "Light", "Hell", "Claro";
    look_dark: "Dark", "Dunkel", "Oscuro";
    language_field: "Language", "Sprache", "Idioma";
    animations: "Animations", "Animationen", "Animaciones";
    week_starts: "The week starts on Monday", "Woche beginnt am Montag", "La semana empieza el lunes";
    reminders: "Reminders", "Erinnerungen", "Recordatorios";
    reminders_hint: "This computer works out the reminders itself while Plandera is open, so the server learns nothing about them.", "Dieser Computer berechnet die Erinnerungen selbst, solange Plandera geöffnet ist. Der Server erfährt nichts davon.", "Este ordenador calcula los recordatorios mientras Plandera está abierto. El servidor no se entera de nada.";
    reminders_on: "Remind me", "Erinnern", "Recordarme";
    before_events: "Before events", "Vor Terminen", "Antes de los eventos";
    whole_day_time: "Whole days and due to-dos at", "Ganztägiges und fällige Aufgaben um", "Días completos y tareas que vencen a las";
    remind_tasks: "Also of to-dos", "Auch an Aufgaben", "También de tareas";
    version: "Version {version}", "Version {version}", "Versión {version}";
    due_today: "Due today", "Heute fällig", "Vence hoy";
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The names of the gaps in a text, sorted.
    fn gaps(text: &str) -> Vec<&str> {
        let mut gaps: Vec<&str> = text
            .split('{')
            .skip(1)
            .filter_map(|part| part.split('}').next())
            .collect();
        gaps.sort_unstable();
        gaps
    }

    #[test]
    fn translations_have_the_same_gaps() {
        for (name, texts) in ALL {
            assert!(
                texts
                    .iter()
                    .all(|text| !text.is_empty() && gaps(text) == gaps(texts[0])),
                "{name}"
            );
        }
    }
}
