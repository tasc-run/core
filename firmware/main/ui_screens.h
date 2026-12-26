// SPDX-License-Identifier: MPL-2.0
// Generated from src/ui/screens.tsx by node src/ui/screens.ts.

static void view_Splash(const Layout *layout)
{
    splash_mark(layout);
}

static void view_Home(const Layout *layout, unsigned selection, const char *app, const char *position)
{
    toolbar(layout, "Home", false);
    menu_list(layout, (const char *[]){italian ? "Stato" : "Status", italian ? "Info" : "About", italian ? "Note" : "Notes", italian ? "Impostazioni" : "Settings", app, italian ? "Agenda" : "Organizer"}, 6, selection);
    system_footer(layout, "System", position);
}

static void view_Status(const Layout *layout, const char *core, const char *runtimeLabel, const char *runtime, const char *storageLabel, const char *storage)
{
    toolbar(layout, "Status", true);
    field(layout, 0, "Core", core);
    field(layout, 1, runtimeLabel, runtime);
    field(layout, 2, storageLabel, storage);
    system_footer(layout, "Display", "240 x 320");
}

static void view_About(const Layout *layout, const char *runtimeLabel, const char *runtime, const char *model, const char *panel)
{
    toolbar(layout, "About", true);
    field(layout, 0, "System", "Tasc");
    field(layout, 1, runtimeLabel, runtime);
    field(layout, 2, "Model", model);
    system_footer(layout, panel, "B/W touch");
}

static void view_Settings(const Layout *layout, unsigned selection, const char *scale, const char *palette, bool clock, const char *saved)
{
    toolbar(layout, italian ? "Impostazioni" : "Settings", true);
    {
        UiRect TascBounds = (UiRect){12, 54, 216, 215};
        ui_select(layout, ui_stack(TascBounds, 7, 2, 0), italian ? "Corpo" : "Size", scale, selection == 0);
        ui_select(layout, ui_stack(TascBounds, 7, 2, 1), italian ? "Tema" : "Theme", palette, selection == 1);
        navigation_row(layout, ui_stack(TascBounds, 7, 2, 2), italian ? "Dispositivo" : "Device", selection == 2);
        navigation_row(layout, ui_stack(TascBounds, 7, 2, 3), italian ? "Energia" : "Power", selection == 3);
        navigation_row(layout, ui_stack(TascBounds, 7, 2, 4), italian ? "Data e ora" : "Date & time", selection == 4);
        navigation_row(layout, ui_stack(TascBounds, 7, 2, 5), italian ? "Preferenze" : "Preferences", selection == 5);
        navigation_row(layout, ui_stack(TascBounds, 7, 2, 6), italian ? "Trova Tasc" : "Find my device", selection == 6);
    }
    if (clock) system_footer(layout, "Clock", "Save to apply");
    if (!clock) system_footer(layout, "Display", saved);
}

static void view_DateTime(const Layout *layout, unsigned mode, bool automatic, const char *zone, const char *date, const char *time, const char *hint, bool editing, bool saving)
{
    toolbar(layout, "Date & time", true);
    {
        UiRect TascBounds = (UiRect){12, 62, 216, 156};
        ui_toggle(layout, ui_stack(TascBounds, 4, 4, 0), "Source", automatic, "GPS auto", "Manual", mode == 0);
        stepper(layout, ui_stack(TascBounds, 4, 4, 1), zone, mode == 1);
        input_row(layout, ui_stack(TascBounds, 4, 4, 2), "Date", date, automatic, mode == 2);
        input_row(layout, ui_stack(TascBounds, 4, 4, 3), "Time", time, automatic, mode == 3);
    }
    ui_text((UiRect){12, 220, 216, 38}, hint, layout->caption, UI_CENTER, true);
    {
        UiRect TascBounds = (UiRect){0, 258, 240, 53};
        ui_button(layout, inset_cell(ui_grid(TascBounds, 3, 1, 0, 0), 2, 0), "Cancel", false, true);
        if (editing) ui_button(layout, inset_cell(ui_grid(TascBounds, 3, 1, 0, 1), 2, 0), "Bk", false, true);
        ui_button(layout, inset_cell(ui_grid(TascBounds, 3, 1, 0, 2), 2, 0), "Save", saving, true);
    }
}

static void view_Device(const Layout *layout, const char *title, const char *detail, const char *position, UiRect heading, const FeatureRow *features, unsigned supported, unsigned ready, unsigned enabled, UiRect actions)
{
    toolbar(layout, title, true);
    ui_text(heading, detail, layout->caption, UI_LEFT, true);
    ui_text(heading, position, layout->caption, UI_RIGHT, true);
    feature_list(layout, heading, features, supported, ready, enabled);
    {
        UiRect TascBounds = actions;
        ui_button(layout, ui_grid(TascBounds, 2, 1, 8, 0), "Prev", false, true);
        ui_button(layout, ui_grid(TascBounds, 2, 1, 8, 1), "Next", true, true);
    }
}

static void view_Finder(const Layout *layout, const char *simulation, const char *phone, const char *status, const char *hint, const char *route, bool paired, bool mesh, UiRect actions, const char *first, const char *second, bool focused, bool enabled)
{
    toolbar(layout, "Tasc Link", true);
    ui_text((UiRect){12, 55, 216, 28}, simulation, layout->caption, UI_CENTER, true);
    rectangle(12, 90, TEXT_WIDTH, 1, true);
    ui_text((UiRect){12, 108, 216, 30}, phone, layout->body, UI_CENTER, true);
    ui_text((UiRect){12, 142, 216, 40}, status, layout->title, UI_CENTER, true);
    if (!paired) ui_text((UiRect){12, 193, 216, 36}, hint, layout->caption, UI_CENTER, true);
    if (paired) ui_text((UiRect){12, 181, 216, 30}, hint, layout->caption, UI_CENTER, true);
    if (paired) ui_button(layout, (UiRect){12, 216, 216, 40}, route, mesh, true);
    {
        UiRect TascBounds = actions;
        ui_button(layout, ui_grid(TascBounds, 2, 1, 8, 0), first, focused, enabled);
        ui_button(layout, ui_grid(TascBounds, 2, 1, 8, 1), second, !focused, true);
    }
}

static void view_Power(const Layout *layout, unsigned selection, unsigned battery, bool saving, bool blocked, bool charging, const char *policy, const char *mode)
{
    toolbar(layout, "Power", true);
    {
        UiRect TascBounds = menu_area(layout);
        battery_row(layout, ui_stack(TascBounds, 4, layout->menu_step - layout->menu_height, 0), battery, charging);
        ui_toggle(layout, ui_stack(TascBounds, 4, layout->menu_step - layout->menu_height, 1), "Battery saver", saving, "On", "Off", selection == 1);
        ui_toggle(layout, ui_stack(TascBounds, 4, layout->menu_step - layout->menu_height, 2), "Sensors", blocked, "Block", "Allow", selection == 2);
        navigation_row(layout, ui_stack(TascBounds, 4, layout->menu_step - layout->menu_height, 3), "Sleep now", selection == 3);
    }
    system_footer(layout, policy, mode);
}

static void view_Sleep(const Layout *layout, UiRect prompt)
{
    ui_dialog(layout, prompt, "Asleep", "Tap or press a key");
}

static void view_Notes(const Layout *layout, const char *text, unsigned start, unsigned end, unsigned flags, const char *message, const char *count, bool save, bool clear)
{
    toolbar(layout, "Notes", true);
    ui_input_field(layout, text, start, end, flags);
    status_bar(layout, message, count);
    ui_button(layout, (UiRect){12, layout->button, 130, 310 - layout->button}, "Save", true, save);
    ui_button(layout, (UiRect){150, layout->button, 78, 310 - layout->button}, "Clear", false, clear);
}

static void view_TimerMissing(const Layout *layout)
{
    toolbar(layout, "Timer", true);
    field(layout, 1, "Not installed", "Open App Manager");
    system_footer(layout, "Timer", "Unavailable");
}

static void view_Timer(const Layout *layout, const char *status, unsigned remaining, unsigned elapsed, unsigned duration, const char *preset, bool running, const char *access, const char *action)
{
    toolbar(layout, "Timer", true);
    centered_label(layout, 64, status);
    countdown(layout, remaining);
    ui_progress((UiRect){12, 148, TEXT_WIDTH, UI_PROGRESS_HEIGHT}, elapsed, duration);
    preset_label(layout, 184, preset, !running);
    rectangle(12, 211, TEXT_WIDTH, 1, true);
    centered_caption(layout, 235, access);
    ui_button(layout, (UiRect){12, layout->button, 130, 310 - layout->button}, action, true, true);
    ui_button(layout, (UiRect){150, layout->button, 78, 310 - layout->button}, "Reset", false, true);
}

static void view_AppGrid(const Layout *layout, const WidgetLayout *keys, const char *title, const char *value, const char *caption, unsigned focus)
{
    app_title(layout, title);
    ui_text((UiRect){12, layout->header + 2, TEXT_WIDTH, 20}, caption, layout->caption, UI_RIGHT, true);
    readout(layout, (UiRect){12, layout->header + 21, TEXT_WIDTH, 28}, value);
    keypad(layout, (UiRect){10, layout->header + 52, 220, 262 - layout->header}, keys, focus);
}

static void view_Organizer(const Layout *layout, const char *lines)
{
    sheet_title(layout, lines);
    sheet_rows(layout, lines);
    {
        UiRect TascBounds = (UiRect){3, 271, 234, 43};
        sheet_key(layout, ui_grid(TascBounds, 3, 1, 3, 0), lines, 0, false);
        sheet_key(layout, ui_grid(TascBounds, 3, 1, 3, 1), lines, 1, true);
        sheet_key(layout, ui_grid(TascBounds, 3, 1, 3, 2), lines, 2, false);
    }
}

static void view_Calendar(const Layout *layout, UiRect clock, const char *now, bool empty, UiRect content, const char *step, const char *title, const char *date, const char *time, const char *alarm, const char *hint, unsigned mode, bool due)
{
    toolbar(layout, "Calendar", true);
    ui_text(clock, "Now", layout->caption, UI_LEFT, true);
    ui_text(clock, now, layout->caption, UI_RIGHT, true);
    rectangle(12, clock.y + clock.h, TEXT_WIDTH, 1, true);
    if (empty) ui_dialog(layout, (UiRect){12, 104, 216, 78}, "No events", "Choose New to start");
    {
        UiRect TascBounds = content;
        if (!empty) ui_text(ui_stack(TascBounds, 5, 0, 0), step, layout->caption, UI_CENTER, true);
        if (!empty) edit_field(layout, ui_stack(TascBounds, 5, 0, 1), title, mode == 1);
        if (!empty) date_fields(layout, ui_stack(TascBounds, 5, 0, 2), date, time, mode);
        if (!empty) alarm_field(layout, ui_stack(TascBounds, 5, 0, 3), alarm, mode, due);
        ui_text(ui_stack(TascBounds, 5, 0, 4), hint, layout->caption, UI_CENTER, true);
    }
}

static void view_CalendarActions(const Layout *layout, bool browsing, bool populated, bool acknowledge, bool hasLeft, bool choosing, const char *action, const char *confirm)
{
    {
        UiRect TascBounds = (UiRect){0, 240, 240, 76};
        if (populated) ui_button(layout, inset_cell(ui_grid(TascBounds, 3, 2, 0, 0), 2, 2), "<", false, true);
        if (browsing) ui_button(layout, inset_cell(ui_grid(TascBounds, 3, 2, 0, 1), 2, 2), "New", true, true);
        if (populated) ui_button(layout, inset_cell(ui_grid(TascBounds, 3, 2, 0, 2), 2, 2), ">", false, true);
        if (populated) ui_button(layout, inset_cell(ui_grid(TascBounds, 3, 2, 0, 3), 2, 2), "Edit", false, true);
        if (populated) ui_button(layout, inset_cell(ui_grid(TascBounds, 3, 2, 0, 4), 2, 2), "Del", false, true);
        if (acknowledge) ui_button(layout, inset_cell(ui_grid(TascBounds, 3, 2, 0, 5), 2, 2), "Ack", true, true);
    }
    if (!browsing) {
        UiRect TascBounds = (UiRect){0, 240, 240, 76};
        if (hasLeft) ui_button(layout, inset_cell(ui_grid(TascBounds, 3, 2, 0, 0), 2, 2), action, false, true);
        if (choosing) ui_button(layout, inset_cell(ui_grid(TascBounds, 3, 2, 0, 2), 2, 2), ">", false, true);
        ui_button(layout, inset_cell(ui_grid(TascBounds, 3, 2, 0, 3), 2, 2), "Back", false, true);
        ui_button(layout, inset_cell(ui_grid(TascBounds, 3, 2, 0, 4), 2, 2), confirm, true, true);
        ui_button(layout, inset_cell(ui_grid(TascBounds, 3, 2, 0, 5), 2, 2), "Cancel", false, true);
    }
}

static void view_Pending(const Layout *layout, bool due)
{
    bell(layout, due);
}

static void view_Reminder(const Layout *layout, const char *preview, const char *time)
{
    banner((UiRect){0, 272, 240, 48});
    ui_text((UiRect){12, 272, 216, 24}, preview, layout->body, UI_LEFT, !true);
    ui_text((UiRect){12, 296, 60, 24}, time, layout->caption, UI_LEFT, !true);
    ui_text((UiRect){142, 296, 86, 24}, "Open >", layout->caption, UI_RIGHT, !true);
}
