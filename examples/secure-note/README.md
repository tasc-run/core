# Secure storage example

The [Rust release](dist/secure-note.tasc) and [Go update](dist/secure-note-go.tasc) exercise a private SDK secret slot on protected devices. The app uses synthetic bytes. Its screen displays only the state of the sample.

- **Set** stages the sample in slot 3. Enable saving to retain it.
- **Get** displays **Present** or **Empty**. Rust compares all 123 bytes. Go checks the length and the first, middle and last bytes to stay within the firmware event budget. SDK tests compare the complete sample from both apps.
- **Del** clears the slot. Confirm the result after reopening the app.

See the [SDK contract and verification steps](../../sdk/secure-storage.md). This sample requires a protected host and cannot run in the default in-memory preview.
