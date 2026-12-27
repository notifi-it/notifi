.PHONY: dev deploy migration migrate check-migrations migrate-remote typecheck lint gen-vectors gen-copy check-copy \
	gen-site check-site-html gen-site-md check-site-md check-site check-send check-backend gen-api check-api \
	app-project app-preflight app-dmg app-testflight app-submit app-appstore \
	app-submit-mac app-submit-uploaded-mac app-resubmit-mac app-metadata-mac app-screenshots-mac screens-mac-store \
	app-metadata app-metadata-check app-screenshots app-resubmit shots doc-shots screens screens-mac \
	film film-gif film-stills check-film

# The capture scripts need a python3 with Pillow and fontTools, and the
# fastlane lanes need the bundler version Gemfile.lock pins. Neither is what a
# bare `python3` or `bundle` resolves to on every shell -- a login shell that
# puts /usr/bin first hands the system interpreters over, and a run then fails
# after the captures, on the framing step. So the Makefile picks each by what
# it can do and exports the choice; the scripts fall back to the bare name
# when run outside make.
PYTHON := $(shell for p in python3 /Library/Frameworks/Python.framework/Versions/3.11/bin/python3 \
	/opt/homebrew/bin/python3 /usr/local/bin/python3; do \
	"$$p" -c 'import PIL, fontTools' >/dev/null 2>&1 && { echo "$$p"; break; }; done)
BUNDLE := $(shell want=$$(awk '/BUNDLED WITH/{getline; print $$1}' apps/app/Gemfile.lock); \
	for b in bundle /opt/homebrew/opt/ruby/bin/bundle; do \
	"$$b" --version 2>/dev/null | grep -q " $$want$$" && { echo "$$b"; break; }; done)
export PYTHON BUNDLE

# Random port so parallel worktrees never collide. The signed canonical string
# binds the host, so --host must carry the same port as --port; the pinned
# [dev] block in wrangler.toml only covers running `wrangler dev` bare.
dev:
	cd apps/api && port=$$(node -e 'const s=require("net").createServer();s.listen(0,()=>{console.log(s.address().port);s.close()})') && \
		pnpm wrangler dev --port $$port --host localhost:$$port

deploy:
	cd apps/api && pnpm wrangler deploy

migration:
	cd apps/api && node scripts/new-migration.mjs $(name)

migrate:
	cd apps/api && pnpm wrangler d1 migrations apply notifi-prod --local

migrate-remote:
	cd apps/api && pnpm wrangler d1 migrations apply notifi-prod --remote

typecheck:
	pnpm -r typecheck

check-migrations:
	node scripts/check-migrations.mjs

lint:
	node scripts/lint-comments.mjs

emdashes:
	node scripts/find-emdashes.mjs

gen-vectors:
	pnpm --filter @notifi/contract gen-vectors

# Copy lives in packages/copy and nowhere else. The API imports it; the app reads
# the Swift file this writes. `check-copy` is the CI half: it regenerates in
# memory and fails if Copy.swift on disk has drifted.
gen-copy:
	pnpm --filter @notifi/copy gen-copy

check-copy:
	pnpm --filter @notifi/copy check-copy

# The website's pages, assembled from packages/site. One stylesheet, one
# script and one set of facts — the social URLs, the contact address, the
# App Store link — instead of a copy per page. The seven doc pages are written
# out whole; index.html keeps its own body and gets its footer, its schema and
# its API section spliced between the `<!-- gen:… -->` markers.
gen-site:
	pnpm --filter @notifi/site gen-site

check-site-html:
	pnpm --filter @notifi/site check-site-html

# The API reference, from packages/apidoc outwards. That one module is the
# source of truth for the /docs page, openapi.json, the Postman and Bruno
# collections, and the landing page's parameter table and code samples; all
# five are generated and must never be edited by hand. `check-api` is the CI
# half and fails on drift.
gen-api:
	pnpm --filter @notifi/apidoc gen-api

check-api:
	pnpm --filter @notifi/apidoc check-api

# The website twice over. Every doc-shaped page in apps/api/public is converted
# to a .md sibling, which is what the Worker serves to a request asking for
# `Accept: text/markdown`. The HTML is the source; the .md files are generated
# and must never be edited by hand. index.md is the exception and is written by
# hand, because the landing page does not survive a mechanical conversion.
gen-site-md:
	node scripts/gen-site-md.mjs

check-site-md:
	node scripts/gen-site-md.mjs --check

# The agent-facing contract of the website, against a running origin: the
# Markdown variant of every page, `Vary: Accept`, the 406, and the 404 that
# answers with a site map. Defaults to production; set BASE=http://localhost:8787
# to check a local `make dev` before deploying.
check-site:
	node scripts/check-site.mjs $(BASE)

check-send:
	node scripts/check-send.mjs $(BASE)

# The backend's business rules: signed auth, keys, sealing, collecting, the
# purge, the live connection and every way APNs can refuse. Starts its own
# throwaway Worker and a fake APNs, so it needs no `make dev` and no secrets.
check-backend:
	cd apps/api && node scripts/check-backend.mjs

# The landing page's launch animation. sketches/gif/gen.py is the scene;
# build.py injects it between the gf: markers in index.html, and the injected
# result is committed. check-film fails a build where the two disagree.
film:
	cd sketches/gif && python3 build.py

check-film:
	node scripts/check-film.mjs

film-gif:
	cd sketches/gif && node capture.mjs

# The same film cut for YouTube and the listings that take a video: 16:9 at
# 2560x1440, heading centred above the scene, no grain, 50fps. Writes
# sketches/gif/out/notifi-wide.{mp4,gif}; the GIF is 1920x1080 at 25fps.
film-wide:
	cd sketches/gif && WIDE=1 node capture.mjs

# One still per scene, each at the point a click brings the film to rest:
# typed, delivered, bell upright, both the terminal and that scene's device at
# full opacity. These are the gallery slides.
film-stills:
	cd sketches/gif && node stills.mjs

app-project:
	cd apps/app && xcodegen generate

# Check tooling, signing identities and credentials without building anything.
app-preflight:
	apps/app/Scripts/with-credentials.sh preflight

# The lanes run xcodegen themselves rather than depending on app-project: it must
# run with DEVELOPMENT_TEAM exported, or project.yml interpolates an empty team and
# every signed build fails with "requires a development team".
#
# The direct-download macOS channel: a Developer ID DMG with Sparkle updates.
app-dmg:
	apps/app/Scripts/with-credentials.sh $(BUNDLE) exec fastlane mac dmg

# The Mac App Store channel: the notifi-macOS-AppStore target (no Sparkle, no
# temporary-exception entitlements), exported as a pkg and submitted to the
# same App Store Connect record as iOS. The two channels coexist -- the DMG
# and its appcast are untouched by this.
app-submit-mac:
	apps/app/Scripts/with-credentials.sh bundle exec fastlane mac submit

# After a `v*` tag: CI has uploaded the pkg, this attaches it and submits.
app-submit-uploaded-mac:
	apps/app/Scripts/with-credentials.sh bundle exec fastlane mac submit_uploaded

app-resubmit-mac:
	apps/app/Scripts/with-credentials.sh bundle exec fastlane mac resubmit

app-metadata-mac:
	apps/app/Scripts/with-credentials.sh bundle exec fastlane mac metadata

app-screenshots-mac:
	apps/app/Scripts/with-credentials.sh bundle exec fastlane mac screenshots

# Re-render fastlane/screenshots-macos from the popover capture. Uses the raw
# capture a `make screens-mac` run left in /tmp when there is one, else the
# committed site asset -- so this needs no human at the machine.
screens-mac-store:
	python3 apps/app/Scripts/appstore-frames-mac.py

# iOS ships through the App Store, in two steps. `app-testflight` puts a build in
# front of testers; `app-submit` builds the same thing again and submits that
# version for review. SKIP_UPLOAD=1 works on both: it builds and signs without
# uploading or submitting anything.
app-testflight:
	apps/app/Scripts/with-credentials.sh $(BUNDLE) exec fastlane ios beta

# Submitting for review is not undoable from here -- withdrawing a submission is a
# click in App Store Connect -- so it gets its own target rather than a flag on the
# TestFlight one. Push the listing copy with `app-metadata` first if it changed:
# this lane attaches the binary and submits, it does not upload metadata.
app-submit:
	apps/app/Scripts/with-credentials.sh $(BUNDLE) exec fastlane ios submit

# After `app-submit` uploaded the binary but stopped before submitting: pushes
# the listing, attaches that build and submits. MARKETING_VERSION=X.Y required.
app-submit-uploaded:
	apps/app/Scripts/with-credentials.sh $(BUNDLE) exec fastlane ios submit_uploaded

# `app-appstore` used to mean TestFlight, which stopped being an honest name once
# a real submission target existed. Refuse rather than guess: one of the two
# things it could now mean submits the app for review.
app-appstore:
	@echo "app-appstore is gone -- it meant TestFlight, which was misleading."
	@echo "  make app-testflight   upload a build to TestFlight"
	@echo "  make app-submit       submit the current version for App Store review"
	@exit 1

# App Store listing text lives in apps/app/fastlane/metadata and is pushed from
# there, so the store copy is reviewed like the rest of the repo rather than
# typed into a web form. Screenshots are not managed here -- see the metadata
# lane in the Fastfile for why.
app-metadata-check:
	apps/app/Scripts/with-credentials.sh $(BUNDLE) exec fastlane ios metadata_check

app-metadata:
	apps/app/Scripts/with-credentials.sh $(BUNDLE) exec fastlane ios metadata

# Screenshots are their own target because Apple locks them once a version is
# submitted while it leaves the listing text writable -- one target for both
# means a copy fix after submission fails on a half it did not need to touch.
app-screenshots:
	apps/app/Scripts/with-credentials.sh $(BUNDLE) exec fastlane ios screenshots

# Puts the current version back in review with no new build, for a listing that
# changed after it was submitted. Cancel the open submission first.
app-resubmit:
	apps/app/Scripts/with-credentials.sh $(BUNDLE) exec fastlane ios resubmit

# Verifying a layout change: one command, one screenshot per tab, from a
# Simulator that stays booted between runs. SKIP_BUILD=1 when no Swift changed.
shots:
	apps/app/Scripts/shots.sh

# The two figures /docs shows: the Settings screen and a key's screen. Captures
# both, then crops them to the boxes in doc-shots.py — never crop by hand, or
# the figure quietly starts showing the wrong part of the screen.
doc-shots:
	TABS="settings key" apps/app/Scripts/shots.sh
	$(PYTHON) apps/app/Scripts/doc-shots.py

# Every published iOS screenshot from one command: both App Store sets (the
# iPad one is required — ASC refuses a submission without ipadPro129) and the
# four device shots in apps/api/public/screens the website shows.
screens:
	apps/app/Scripts/screens.sh

# The website's Mac popover shot. Separate because it builds and drives the
# real macOS app on this machine, and quits it — relaunch the installed app
# afterwards so Mac push re-registers.
screens-mac:
	apps/app/Scripts/screens-mac.sh
