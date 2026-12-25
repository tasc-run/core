# Mesh

Mesh is an experimental short-message client. It uses Core's optional LoRa service and has no radio driver, network credentials or private database of its own. It keeps only a draft in memory. Treat all text as visible to radio participants and any connected companion. Use sample messages for tests.

## Read and compose

- **Msh (M)** selects Meshtastic. **Cor (C)** selects MeshCore. The caption starts with M or C and shows **Sim**, **Radio**, **Off** or **Blocked** in the inbox.
- **RX (R)** reads the latest message without consuming it. Press again to cycle through up to three 16-character segments. A new sequence starts at segment one. Copy exports the current segment.
- **New (N)** opens an empty draft. Enter up to 16 printable ASCII characters. Paste appends a whole fragment and **Bk** removes the final character. **Esc** discards the draft.
- **OK (K)** opens review. Only **Snd (S)** on that screen queues a message. **Esc** returns to editing. Network changes are ignored during editing and review. If the radio mode changes after review, the app keeps the draft for a fresh review.
- In the inbox **Snd (S)** checks the last transmission. **Queued** means Core accepted the message. **To radio** means it was forwarded to a radio. **Virtual peer** applies to simulation only. None of these proves delivery to a person.

Use the virtual radio for local tests. A real serial companion requires separate setup and explicit consent before transmitting. This example cannot provide emergency communications or guarantee delivery. No messages are sent on startup, refresh, paste or retry after failure.

## Build and test

From Core with the [SDK toolchain](../../sdk/) available, run

```sh
node sdk/cli.ts build examples/mesh --language rust --output examples/mesh/dist/mesh.tasc
node sdk/cli.ts build examples/mesh --language go --revision 2 --output examples/mesh/dist/mesh-go.tasc
node --test examples/mesh/mesh.test.ts
```

The Node tests instantiate both pinned packages with a local test double for `tasc.device`. They check the shared layout, segmented receive, network isolation, explicit review, failure handling and the exact bytes queued. No hardware or external radio is involved.
