SHELL := /bin/sh
BLOOD_BIN := $(HOME)/.blood/bin
export PATH := $(BLOOD_BIN):/opt/homebrew/opt/lld/bin:/usr/local/opt/lld/bin:$(PATH)

BLOOD ?= $(if $(wildcard $(BLOOD_BIN)/blood),$(BLOOD_BIN)/blood,blood)
CPU ?= native
# Blood 0.0.30 defaults to macOS 15.0 without an explicit native target.
ifeq ($(shell uname -s)-$(shell uname -m),Darwin-arm64)
export MACOSX_DEPLOYMENT_TARGET ?= 14.4
NATIVE_TARGET := --target macos-arm64
endif
COUNT ?= 1000
HOST ?= 127.0.0.1
PORT ?= 8090
DATA ?= ./soret-data
SERVER_URL ?= http://$(HOST):$(PORT)

.PHONY: all build mcp cli test-mcp server wasm desktop app stress check lint test test-release test-web test-libraw-shim test-ai-shim test-all run-server run-desktop clean help

all: build

## Build all native binaries and the Wasm editor
build: server wasm desktop mcp cli

mcp:
	BLOOD_CPU=$(CPU) $(BLOOD) build soret.mcp.main $(NATIVE_TARGET) --opt 3 --lto thin -o ./soret-mcp

cli:
	BLOOD_CPU=$(CPU) $(BLOOD) build soret.cli.main $(NATIVE_TARGET) --opt 3 --lto thin -o ./soret-cli

test-mcp: server desktop mcp cli
	$(BLOOD) test pkg/automation
	$(BLOOD) test pkg/mcp
	python3 pkg/mcp/tests/protocol_test.py

## Build ./soret-server
server:
	BLOOD_CPU=$(CPU) $(BLOOD) build soret.server.main $(NATIVE_TARGET) --opt 3 --lto thin -o ./soret-server

## Build ./web/soret.wasm
wasm:
	$(BLOOD) build soret.wasm --target wasm32-unknown-unknown --emit cdylib --opt 3 -o ./web/soret.wasm

## Build ./soret-desktop
desktop:
	BLOOD_CPU=$(CPU) $(BLOOD) build soret.desktop.main $(NATIVE_TARGET) --opt 3 --lto thin -o ./soret-desktop

## Assemble and ad-hoc sign the native macOS application
app: desktop mcp
	scripts/package-macos-app.sh

## Import a disposable library, exercise HTTP and check GPU readbacks
stress: server desktop
	python3 scripts/stress_test.py --count $(COUNT)

## Typecheck and lint workspace
check:
	$(BLOOD) check
	$(BLOOD) lint

## Run Blood lint
lint:
	$(BLOOD) lint

## Run Blood test suite
test:
	$(BLOOD) test

## Run Desktop release tests (with real RAW benchmarks if present)
test-release:
	BLOOD_CPU=$(CPU) $(BLOOD) test pkg/desktop --release --show-output

## Run Web smoke, Firefox, and HTTP burst suites (set SORET_RAWS_DIR=/path/to/raws for RAW tests)
test-web: server wasm
	node web/tests/smoke_test.mjs
	node web/tests/firefox_test.mjs
	python3 pkg/server/tests/http_burst.py

## Verify offline runtime discovery and the disabled AI path
test-ai-shim:
	sh pkg/ai/tests/shim_test.sh

## Test runtime discovery and RAW sensor bounds without installing LibRaw
test-libraw-shim:
	@set -e; dir=$$(mktemp -d); trap 'rm -rf "$$dir"' EXIT; \
	$(CC) -std=c11 -Wall -Wextra -Werror -pedantic pkg/libraw/tests/shim_test.c -ldl -lpthread -o "$$dir/shim-test"; \
	"$$dir/shim-test"

## Run full verification suite (check, lint, test, build, web tests)
test-all: check test test-libraw-shim test-ai-shim build test-web test-mcp

## Build and start ./soret-server (override HOST, PORT, DATA)
run-server: server wasm
	./soret-server --data "$(DATA)" --web ./web --host "$(HOST)" --port "$(PORT)"

## Build and launch ./soret-desktop (pass TARGET=/path/to/photos for standalone, else connects to SERVER_URL)
run-desktop: desktop
	@if [ -n "$(TARGET)" ]; then \
		./soret-desktop "$(TARGET)"; \
	else \
		./soret-desktop --server "$(SERVER_URL)"; \
	fi

## Remove built binaries and Wasm artifact
clean:
	rm -f ./soret-mcp ./soret-cli ./soret-server ./soret-desktop ./web/soret.wasm

## Show available targets
help:
	@echo "Soret build targets:"
	@echo "  make               Build all binaries and web/soret.wasm"
	@echo "  make server        Build ./soret-server"
	@echo "  make wasm          Build ./web/soret.wasm"
	@echo "  make desktop       Build ./soret-desktop"
	@echo "  make mcp cli       Build ./soret-mcp and ./soret-cli"
	@echo "  make test-mcp      Run automation unit and protocol tests"
	@echo "  make app           Build and sign dist/Soret.app on macOS"
	@echo "  make stress        Stress test COUNT=$(COUNT) (set SORET_RAWS_DIR for Sony RAWs)"
	@echo "  make run-server    Build and run server on $(SERVER_URL) (DATA=$(DATA))"
	@echo "  make run-desktop   Build and run desktop (TARGET=/path/to/photos or SERVER_URL=$(SERVER_URL))"
	@echo "  make check         Run blood check + blood lint"
	@echo "  make test          Run blood test"
	@echo "  make test-web      Run Web smoke, Firefox, and HTTP burst tests"
	@echo "  make test-all      Run full check, test, build, and web test suite"
	@echo "  make clean         Remove built binaries and web/soret.wasm"
