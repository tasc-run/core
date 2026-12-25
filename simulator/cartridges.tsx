// SPDX-License-Identifier: MPL-2.0
// Tasc UI for the HTML profile demo. app.ts supplies list items, values and actions.
export const Cartridges = () => (
  <Screen>
    <Splash label="Starting up" />
    <Running>
      <Toolbar label="Home" />
      <List bind="menu" />
      <Stack bind="notes">
        <InputField bind="note" label="Note" placeholder="Write a note…" />
        <Status bind="saved" />
      </Stack>
      <Stack bind="clock">
        <Time bind="wall" />
        <Text bind="date" caption="zone" />
      </Stack>
      <Stack bind="timer">
        <Output bind="remaining" />
        <Select bind="minutes" label="Duration" />
        <Grid>
          <Button action="toggle" label="Start" />
          <Button action="reset" label="Reset" />
        </Grid>
      </Stack>
      <Stack bind="settings">
        <Select bind="appearance" label="Theme" />
        <Select bind="device-size" label="Text" accessible="Text size" />
        <Status bind="size-status" label="System uses your device theme." />
        <Button action="restart" label="Restart simulator" />
      </Stack>
      <Footer left="active" right="time" />
    </Running>
  </Screen>
);
