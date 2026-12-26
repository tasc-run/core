// SPDX-License-Identifier: MPL-2.0
// Tasc UI system views. Bindings borrow values for one frame.

export const Splash = () => (
  <Screen>
    <Wordmark />
  </Screen>
);

export const Home = (selection: number, app: string, position: string) => (
  <Screen>
    <Toolbar label="Home" navigation={false} />
    <List focus={selection}>
      <Item label="Status" it="Stato" />
      <Item label="About" it="Info" />
      <Item label="Notes" it="Note" />
      <Item label="Settings" it="Impostazioni" />
      <Item label={app} />
      <Item label="Organizer" it="Agenda" />
    </List>
    <Footer left="System" right={position} />
  </Screen>
);

export const Status = (core: string, runtimeLabel: string, runtime: string, storageLabel: string, storage: string) => (
  <Screen>
    <Toolbar label="Status" />
    <Field row={0} label="Core" value={core} />
    <Field row={1} label={runtimeLabel} value={runtime} />
    <Field row={2} label={storageLabel} value={storage} />
    <Footer left="Display" right="240 x 320" />
  </Screen>
);

export const About = (runtimeLabel: string, runtime: string, model: string, panel: string) => (
  <Screen>
    <Toolbar label="About" />
    <Field row={0} label="System" value="Tasc" />
    <Field row={1} label={runtimeLabel} value={runtime} />
    <Field row={2} label="Model" value={model} />
    <Footer left={panel} right="B/W touch" />
  </Screen>
);

export const Settings = (selection: number, scale: string, palette: string, clock: boolean, saved: string) => (
  <Screen>
    <Toolbar label="Settings" it="Impostazioni" />
    <Stack box="12 54 216 215" gap={2}>
      <Select label="Size" it="Corpo" value={scale} focus={selection} />
      <Select label="Theme" it="Tema" value={palette} focus={selection} />
      <LinkRow label="Device" it="Dispositivo" focus={selection} />
      <LinkRow label="Power" it="Energia" focus={selection} />
      <LinkRow label="Date &amp; time" it="Data e ora" focus={selection} />
      <LinkRow label="Preferences" it="Preferenze" focus={selection} />
      <LinkRow label="Find my device" it="Trova Tasc" focus={selection} />
    </Stack>
    <Footer when={clock} left="Clock" right="Save to apply" />
    <Footer when={!clock} left="Display" right={saved} />
  </Screen>
);

export const DateTime = (mode: number, automatic: boolean, zone: string, date: string, time: string, hint: string, editing: boolean, saving: boolean) => (
  <Screen>
    <Toolbar label="Date &amp; time" />
    <Stack box="12 62 216 156" gap={4}>
      <Toggle label="Source" checked={automatic} on="GPS auto" off="Manual" focus={mode} />
      <Stepper value={zone} focus={mode} />
      <InputRow label="Date" value={date} locked={automatic} focus={mode} />
      <InputRow label="Time" value={time} locked={automatic} focus={mode} />
    </Stack>
    <Text box="12 220 216 38" value={hint} face="caption" align="center" />
    <Grid box="0 258 240 53" columns={3} inset={2}>
      <Button label="Cancel" />
      <Button when={editing} label="Bk" />
      <Button label="Save" primary={saving} />
    </Grid>
  </Screen>
);

export const Device = (title: string, detail: string, position: string, heading: Rect, features: Features, supported: number, ready: number, enabled: number, actions: Rect) => (
  <Screen>
    <Toolbar label={title} />
    <Text box={heading} value={detail} face="caption" align="left" />
    <Text box={heading} value={position} face="caption" align="right" />
    <FeatureList below={heading} items={features} supported={supported} ready={ready} enabled={enabled} />
    <Grid box={actions} columns={2} gap={8}>
      <Button label="Prev" />
      <Button label="Next" primary={true} />
    </Grid>
  </Screen>
);

export const Finder = (simulation: string, phone: string, status: string, hint: string, route: string, paired: boolean, mesh: boolean, actions: Rect, first: string, second: string, focused: boolean, enabled: boolean) => (
  <Screen>
    <Toolbar label="Tasc Link" />
    <Text box="12 55 216 28" value={simulation} face="caption" align="center" />
    <Rule y={90} />
    <Text box="12 108 216 30" value={phone} face="body" align="center" />
    <Text box="12 142 216 40" value={status} face="title" align="center" />
    <Text when={!paired} box="12 193 216 36" value={hint} face="caption" align="center" />
    <Text when={paired} box="12 181 216 30" value={hint} face="caption" align="center" />
    <Button when={paired} box="12 216 216 40" label={route} primary={mesh} />
    <Grid box={actions} columns={2} gap={8}>
      <Button label={first} primary={focused} enabled={enabled} />
      <Button label={second} primary={!focused} />
    </Grid>
  </Screen>
);

export const Power = (selection: number, battery: number, saving: boolean, blocked: boolean, charging: boolean, policy: string, mode: string) => (
  <Screen>
    <Toolbar label="Power" />
    <Stack box="menu" gap="menu">
      <Battery percent={battery} charging={charging} />
      <Toggle label="Battery saver" checked={saving} on="On" off="Off" focus={selection} />
      <Toggle label="Sensors" checked={blocked} on="Block" off="Allow" focus={selection} />
      <LinkRow label="Sleep now" focus={selection} />
    </Stack>
    <Footer left={policy} right={mode} />
  </Screen>
);

export const Sleep = (prompt: Rect) => (
  <Screen>
    <Dialog box={prompt} title="Asleep" message="Tap or press a key" />
  </Screen>
);

export const Notes = (text: string, start: number, end: number, flags: number, message: string, count: string, save: boolean, clear: boolean) => (
  <Screen>
    <Toolbar label="Notes" />
    <Input text={text} start={start} end={end} flags={flags} />
    <StatusBar left={message} right={count} />
    <Button box="primary" label="Save" primary={true} enabled={save} />
    <Button box="secondary" label="Clear" enabled={clear} />
  </Screen>
);

export const TimerMissing = () => (
  <Screen>
    <Toolbar label="Timer" />
    <Field row={1} label="Not installed" value="Open App Manager" />
    <Footer left="Timer" right="Unavailable" />
  </Screen>
);

export const Timer = (status: string, remaining: number, elapsed: number, duration: number, preset: string, running: boolean, access: string, action: string) => (
  <Screen>
    <Toolbar label="Timer" />
    <CenteredLabel top={64} value={status} />
    <Countdown seconds={remaining} />
    <Progress box="progress" value={elapsed} max={duration} />
    <Preset center={184} value={preset} editable={!running} />
    <Rule y={211} />
    <Caption center={235} value={access} />
    <Button box="primary" label={action} primary={true} />
    <Button box="secondary" label="Reset" />
  </Screen>
);

export const AppGrid = (keys: Keypad, title: string, value: string, caption: string, focus: number) => (
  <Screen>
    <AppTitle label={title} />
    <Text box="caption" value={caption} face="caption" align="right" />
    <Readout box="value" value={value} />
    <Keypad box="keys" keys={keys} focus={focus} />
  </Screen>
);

export const Organizer = (lines: Sheet) => (
  <Screen>
    <SheetTitle lines={lines} />
    <SheetRows lines={lines} />
    <Grid box="3 271 234 43" columns={3} gap={3}>
      <SheetKey lines={lines} />
      <SheetKey lines={lines} primary={true} />
      <SheetKey lines={lines} />
    </Grid>
  </Screen>
);

export const Calendar = (clock: Rect, now: string, empty: boolean, content: Rect, step: string, title: string, date: string, time: string, alarm: string, hint: string, mode: number, due: boolean) => (
  <Screen>
    <Toolbar label="Calendar" />
    <Text box={clock} value="Now" face="caption" align="left" />
    <Text box={clock} value={now} face="caption" align="right" />
    <Rule below={clock} />
    <Dialog when={empty} box="12 104 216 78" title="No events" message="Choose New to start" />
    <Stack box={content}>
      <Text when={!empty} value={step} face="caption" align="center" />
      <EditField when={!empty} value={title} focus={mode} />
      <DateFields when={!empty} date={date} time={time} mode={mode} />
      <AlarmField when={!empty} value={alarm} mode={mode} due={due} />
      <Text value={hint} face="caption" align="center" />
    </Stack>
  </Screen>
);

export const CalendarActions = (browsing: boolean, populated: boolean, acknowledge: boolean, hasLeft: boolean, choosing: boolean, action: string, confirm: string) => (
  <Screen>
    <Grid box="0 240 240 76" columns={3} inset={2} verticalInset={2}>
      <Button when={populated} label="&lt;" />
      <Button when={browsing} label="New" primary={true} />
      <Button when={populated} label="&gt;" />
      <Button when={populated} label="Edit" />
      <Button when={populated} label="Del" />
      <Button when={acknowledge} label="Ack" primary={true} />
    </Grid>
    <Grid when={!browsing} box="0 240 240 76" columns={3} inset={2} verticalInset={2}>
      <Button when={hasLeft} label={action} />
      <Space />
      <Button when={choosing} label="&gt;" />
      <Button label="Back" />
      <Button label={confirm} primary={true} />
      <Button label="Cancel" />
    </Grid>
  </Screen>
);

export const Pending = (due: boolean) => (
  <Screen>
    <Bell visible={due} />
  </Screen>
);

export const Reminder = (preview: string, time: string) => (
  <Screen>
    <Banner box="0 272 240 48" />
    <Text box="12 272 216 24" value={preview} face="body" align="left" inverse={true} />
    <Text box="12 296 60 24" value={time} face="caption" align="left" inverse={true} />
    <Text box="142 296 86 24" value="Open &gt;" face="caption" align="right" inverse={true} />
  </Screen>
);
