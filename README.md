<img src="assets/icon.svg" width="64" height="64" alt="">

# soret

Build the local catalog server, browser editor, and native macOS desktop app with Blood 0.0.25 and `wasm-ld`:

```sh
make               # builds ./soret-server, ./web/soret.wasm, and ./soret-desktop
make run-server    # starts http://127.0.0.1:8090
make run-desktop   # opens desktop connected to the server (or TARGET=/path/to/photos)
make help          # list all build, run, and test targets
```

Open [Soret](http://127.0.0.1:8090) and import a folder. See the [server guide](pkg/server/README.md) for smart previews, export and verification.

The [native macOS desktop](pkg/desktop/README.md) can connect to the same catalog or open a local folder for 1:1 RAW inspection.

Created in [T3 Code](https://t3.codes).
