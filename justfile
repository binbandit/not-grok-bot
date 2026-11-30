# Not Grok Bot. Run `just` to see every command.

set shell := ["bash", "-euo", "pipefail", "-c"]

app := "Not Grok Bot"
applications := home_directory() / "Applications"

# Lists the commands.
default:
    @just --list --unsorted

# Installs the dependencies.
setup:
    bun install

# Runs the app from source, reloading as you edit.
dev:
    bun run dev

# Builds the app and the ngb CLI into out/.
build:
    bun run build

# Opens the last build (run `just build` first).
start:
    bun run start

# Lints and checks formatting.
check:
    bun run check

# Fixes what lint and formatting can fix on their own.
fix:
    bun run fix

# Type-checks every part of the app.
typecheck:
    bun run typecheck

# Runs the unit tests (pass a path to run some).
test *paths:
    bun test --timeout 30000 --tsconfig-override tsconfig.node.json {{ if paths == "" { "src" } else { paths } }}

# Builds, then runs the end-to-end tests (pass specs or Playwright flags). Test windows stay invisible.
e2e *args:
    bun run build
    bunx playwright test {{ args }}

# Everything that must pass before a commit: lint, types, unit and end-to-end tests.
gate:
    bun run gate

# Measures the UI on a big seeded team.
bench:
    bun run bench

# Measures token burn through the real engines, against local mock APIs.
bench-tokens:
    bun run bench:tokens

# Builds, then retakes the README's and docs' screenshots into .github/assets/ (pass -g hero for one). Not part of the gate.
screenshots *args:
    bun run build
    bunx playwright test -c playwright.screenshots.config.ts {{ args }}

# Renders resources/icon.svg into the app icon, resources/icon.png.
icon:
    ./node_modules/.bin/electron scripts/render-icon.mjs resources/icon.svg resources/icon.png 1024

# Draws every mark shape, color and eyes, light and dark, into PNGs in `dir`.
marks dir:
    bun --tsconfig-override tsconfig.marks.json scripts/mark-sheet.tsx {{ dir }}

# Runs the docs site locally, reloading as you edit (http://localhost:3000/not-grok-bot).
docs:
    cd docs && bun install && bun run dev

# Builds the docs as the static site GitHub Pages serves, into docs/out.
docs-build:
    cd docs && bun install --frozen-lockfile && bun run build

# Builds the macOS app into release/.
package:
    bun run dist:dir

# Builds the .dmg to share.
dist:
    bun run dist

# Builds the app and puts it in ~/Applications, quitting a running copy first.
install: package
    #!/usr/bin/env bash
    set -euo pipefail
    built="$(find release -maxdepth 2 -type d -name '{{ app }}.app' -print -quit)"
    if [ -z "$built" ]; then
      echo "No {{ app }}.app in release/." >&2
      exit 1
    fi
    # Quit gracefully, as ⌘Q would, so the bots finish writing what they're doing.
    if [ "$(osascript -e 'application "{{ app }}" is running')" = "true" ]; then
      echo "Quitting {{ app }}…"
      osascript -e 'quit app "{{ app }}"'
      for _ in $(seq 1 60); do
        [ "$(osascript -e 'application "{{ app }}" is running')" = "true" ] || break
        sleep 0.5
      done
      if [ "$(osascript -e 'application "{{ app }}" is running')" = "true" ]; then
        echo "{{ app }} didn't quit. Quit it and run just install again." >&2
        exit 1
      fi
    fi
    mkdir -p "{{ applications }}"
    rm -rf "{{ applications }}/{{ app }}.app"
    # ditto keeps the app bundle's links and signatures intact.
    ditto "$built" "{{ applications }}/{{ app }}.app"
    echo "Installed {{ applications }}/{{ app }}.app"

# Takes the app out of ~/Applications. Your bots and chats stay in ~/Library/Application Support.
uninstall:
    rm -rf "{{ applications }}/{{ app }}.app"
    @echo "Removed {{ applications }}/{{ app }}.app"

# Removes build output and test results.
clean:
    rm -rf out release test-results
