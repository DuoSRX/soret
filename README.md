<img src="assets/icon.svg" width="64" height="64" alt="">

# soret

Build the local catalog server and the browser editor with Blood 0.0.25 and `wasm-ld`.

```sh
export PATH="$HOME/.blood/bin:$PATH"
BLOOD_CPU=native blood build soret.server.main --opt 3 --lto thin -o ./soret-server
blood build soret.wasm --target wasm32-unknown-unknown --emit cdylib --opt 3 -o ./web/soret.wasm
./soret-server --web ./web
```

Open [Soret](http://127.0.0.1:8090) and import a folder. See the [server guide](pkg/server/README.md) for smart previews, export and verification.

The [native macOS desktop](pkg/desktop/README.md) can connect to the same catalog or open a local folder for 1:1 RAW inspection.

Created in [T3 Code](https://t3.codes).
