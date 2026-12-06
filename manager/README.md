# VibeSkua Manager

A web page to watch and control a VibeSkua instance from another machine,
like Skua Manager on Windows. It runs in its own small container, next to
VibeSkua or on another host.

- **Bots:** every tab at a glance: character, map, level, gold, HP/MP, the
  script and whether it runs, kills, drops, quests, deaths and relogins, and
  what each tab's Skua and game cost in CPU and memory. Per tab: start/stop the
  script, load a script (search, or browse the Scripts folder), the live script or debug log, show it on
  the VibeSkua desktop, restart it, reload its game, close it.
- **Scripts:** a queue per tab (scripts played one after another, each until
  it ends or for a set time), favourite and recently run scripts, and
  updating the scripts from their repositories.
- **Army:** start/stop all, load a script everywhere (or in the tabs you
  select), log in/out all, jump everyone to a map or player, Skua options for
  every tab, Grid View, open a tab.
- **Accounts:** add, edit and remove accounts while VibeSkua runs. A new
  account opens its tab and logs in, with the Skua options you tick turned on;
  passwords can be set but are never shown again. Accounts set in VibeSkua's
  environment (`AQW_USER_N`) are listed, read-only.
- **Resources:** the container's CPU, memory and load, split by Skua, game
  pages, GPU process, the rest of Electron and the desktop.

It talks to VibeSkua's tab host API from the server, with the API token, so
the browser never sees the token or reaches VibeSkua directly. It has its own
login.

## Using it

Log in with `MANAGER_USER` / `MANAGER_PASSWORD`. The top bar shows whether
VibeSkua answers, its version, uptime and tab count, and the container's CPU,
memory and load. The page refreshes itself every few seconds; there is
nothing to reload.

### Bots

One card per tab:

- **The header:** a box to select the tab (see the Army bar), the tab number
  and the character. Under it, its state (Logged in, Running script, Not logged
  in), with "(headless)" when its Headless Mode is on, and **Shown** on the tab
  the VibeSkua desktop shows now (**In grid** on every tab while its Grid View
  is on).
- **Map, room, level and class, gold, AC, script** (the room needs VibeSkua 1.3.0 or
  newer; it reads "hidden" with Streamer mode on), and HP / MP bars.
- **Running:** how long the running script has run (h:mm:ss, ticking), from
  its last start: a restart, or the next script of a queue, starts it at 0 again.
  Hover for the start time. Needs a VibeSkua newer than 2.1.0.
- **Inventory:** slots used and free ("144/161 (17 free)"), amber with 5 or
  fewer free (drops and quest items need room) and red when full. Needs a
  VibeSkua newer than 1.3.0.
- **Target:** what the character is fighting, with its HP, and every monster
  in the cell (the dead ones struck through).
- **Quest** (click to open; it shows the first quest and its progress while
  closed): the active quests and each requirement as have / need, so you can
  see a quest filling up.
- **Equipment** (click to open; it shows the weapon while closed): class,
  weapon, armor, helm, cape, pet, necklace and ground item, each with its
  enhancement and special enhancement (Valiance, Awe Blast...). Needs a
  VibeSkua 1.3.0 or newer.
- **Character** (click to open; it shows the class and its rank while closed):
  the boosts of what is worn (damage to all or to a monster race, gold,
  reputation, XP, class points; each with its item), the boost items running
  (XP, gold, reputation, class points) with their time left, and the stats as the game's Stats panel shows them: core (STR... LCK),
  combat (attack and spell power, hit chance, cooldown reduction, critical
  chance and multiplier, evasion, max health) and modifiers (damage, physical,
  magical, healing and DoT resistance and boost, mana consumption). Hover a
  modifier for the game's own value.
- **Reputation** (click to open; it shows how many factions, and how many at
  rank 10, while closed): each faction's rank with the reputation to the next
  one. Character and Reputation are read when opened and every 30 s while
  open. AC, Character and Reputation need VibeSkua 2.2.0 or newer.
- **Kills, drops, quests, deaths, relogins** since the session started, and
  what the tab's Skua and game cost in CPU and memory.

Its buttons:

| Button | What |
| :--- | :--- |
| **Start / Stop** | The loaded script. |
| **Load...** | Pick a script: **Search** by name, path, description or tag, in a category, as the Search Scripts window does; or **Browse** the Scripts folder folder by folder (your own and extra repositories, such as `UltrasLW`, included). Click one to fill Path, double-click to load it; **Load & start** starts it too. |
| **Queue...** | The tab's script queue (see [Scripts](#scripts)); the button shows where it is, such as **Queue 2/5** or **(paused)**. |
| **Script options...** | The loaded script's options, as its Options window shows them, grouped (the script's, then CoreBots' and the rest). Change them and **Save**; **Defaults** fills in each option's default. Not while the script runs. **Don't open the options window when this script starts** makes it run with the saved options, without asking (see `SKUA_SKIP_SCRIPT_OPTIONS` in [DOCKER.md](../DOCKER.md)). Options are kept per account: **Save** saves them for the tab's account and as the shared options, which accounts that never saved their own use; **Save for all accounts** makes every account use them. **Add to queue** queues the script with these options (see [Scripts](#scripts)). Options that hold a player or account name are hidden like passwords; **Reveal values** shows them. |
| **Skua options...** | This tab's Skua options (Lag Killer, Hide Players, Disable FX, Skip Cutscenes, Infinite Range, Magnetise, Headless Mode, Function-based Skills, Streamer Mode) as checkboxes with their current values. Each change applies right away. |
| **CoreBots options...** | This account's Options > CoreBots, as Skua's window has it. **Loadout:** the Solo, Farm, Dodge and Boss class, each class's mode (from its skills) and, with **Specify equipment**, its equipment. **Options** and **Other:** rooms, delays, auto-enhance, best gear, boosters, Nation farms and the rest. **Save** writes the account's options file; scripts use it from their next start. Needs VibeSkua 1.3.0 or newer and a logged-in tab. **Inventory:** what the character wears, by slot, then the rest of the inventory (equippable items only, or everything), searchable and by category; **Equip** / **Unequip** as the game allows them, and why not when it does not (the class and the weapon are only replaced, an unenhanced weapon, helm or cape cannot be worn, member items need membership; elixirs and tonics are used, not equipped). Not in combat or while the tab's script runs. **Bank:** the account's bank and inventory side by side, with their slots (AC items take no bank slot), searchable and filtered by AC or not and by category; **To bank** / **To inventory** moves an item at once. Equipped items stay where they are, and moves are refused while the tab's script runs. The Inventory and Bank tabs need a VibeSkua newer than 1.3.0. |
| **Log in / Log out** | Log this tab's account in, or out (asks first; a running script stops). The button shows whichever applies. |
| **Log** | The live script, debug or Flash log, following new lines. Each tab opens its own log window, so several can stay open at once. |
| **Preview** | The character drawn on the page with AQW's own character viewer (the one on account.aq.com's character pages), running in Ruffle in your browser: its current class or armor, helm, cape, weapon, pet, ground item, hair and colors. Click an item from the inventory (or the bank, with **Add bank items**) to try it on; the drawing changes, the game does not. **Undo** on a slot or **Reset** goes back to what is worn; **Helm**, **Cape** and **Pet** show or hide them. **Equip tried items** equips the inventory items tried on (not in combat or while the tab's script runs; bank items must be moved to the inventory first). Trying a class on takes the armor off in the drawing, since the game draws the armor over the class. Needs a VibeSkua with `GET /look`. |
| **Show** | Bring the tab to the front on the VibeSkua desktop. |
| **Restart** | Restart the tab's Skua (a running script stops). With the Electron game the game stays logged in; with the native game (`:native` image) the game restarts with it and logs back in by itself. |
| **Reload game** | Restart Skua and reload the game page (it logs in again). |
| **Close** | Close the tab. |

The **Army** bar does the same for every tab at once: start, stop, load a
script, log in or out, **Restart...** (each tab's Skua), jump everyone to a map
or a player, and **Skua options...** (On / Off for each option, since the tabs may differ). **Grid
View** switches the desktop's Grid View, **+ Open tab** opens another tab.

**Some tabs only:** tick the box in the header of the cards you want. The
Army bar is then tinted, its label becomes the selection (**Tabs 2, 4
selected**, with an **x** to clear it), and every button acts on those tabs
only (the ones running): **Start**, **Log out**, **Jump...** and so on, without
"all". The Jump and Skua options dialogs and the Log out question name the
tabs. With no box ticked the buttons act on every tab. The selection stays while
the page is open.

### Scripts

**Queues:** every running tab's queue: where it is, the script it plays and
whether it plays. **Edit...** (or **Queue...** on the tab's card) opens it:

- **Add script...** picks one as **Load...** does; each entry has its
  **min**utes: `0` runs it until it ends by itself, more stops it after that
  long. **Up**, **Down** and **Remove** change the order.
- **Play** starts the current entry (or waits for a script already running to
  end); the next one starts when it has stopped by itself for 45 seconds while
  logged in (a relogin or a recycle in between does not count), or when its
  minutes are up. **Play from here** stops the running script and plays from
  that entry. **Skip** stops the running entry and goes on; **Pause** stops
  going on (the running script keeps running). **Loop** starts over after the
  last one.
- A script started by hand in a tab whose queue plays pauses the queue.
- **Own options:** in **Script options...**, **Add to queue** adds the loaded
  script with the options shown (marked **own options**). They are written as
  the account's options just before the entry starts, and its options window
  stays closed, so one queue can run a script twice, set differently.
  **Use saved options** drops them again.
- **Options...** on an entry gives any queued script options of its own, or
  changes them: the same options as **Script options...**, for the tab's
  account (its own options if it has some, else the shared ones), and
  **Save for this entry** keeps them in the queue. VibeSkua reads them in a
  short-lived Skua process of its own, so the tab can be running another
  script meanwhile (a few seconds the first time, while it compiles).

Queues are played by VibeSkua itself, with this page closed too, and are kept
in `queue.json` next to `accounts.json`, so a queue goes on after a restart or
a redeploy (the entry that was playing starts again).

**Favourites** and **Recently run** (the scripts tabs started lately): **Start**
loads and starts one, **Add to queue** adds it to the end of a tab's queue: a
favourite in the tab picked in **Start in**, a recently run script in the tab
that ran it (its buttons are off while that tab is not running). **Add to favourites** in the Load script window
adds the script in its Path. They are kept in `scripts.json` next to
`accounts.json`, shared by everyone using the page.

**Update scripts** downloads the scripts that changed in the script
repositories; a script you changed yourself (a patched `CoreBots.cs`, say) is
replaced if the repository changed it too. **Reset scripts...** downloads
every one again. The tabs share one Scripts folder, so either does it for all.

### Accounts

Every tab's account, where it comes from and its state. Accounts set in
VibeSkua's environment (`AQW_USER_N`) are read-only here. **+ Add account**
saves one to `accounts.json` in VibeSkua's config folder: the tab, name,
password, server, a script and whether to start it after logging in. It opens
its tab and logs in right away. A password can be replaced but is never shown
again.

**Open tab:** an account whose tab is closed (status "no tab"), from the
environment or added here, has an **Open tab** button: it opens that tab number
again, and the tab logs the account in.

**Skua options** (when adding, not editing): tick the ones the new tab should
have, such as Lag Killer or Hide Players. They are turned on once, when the tab
first logs in; after that they are the tab's own settings, changed with **Skua
options...** on its card. The manager's server does this, so you can close the
page while the tab starts; it waits up to 15 minutes for the login, and writes
what it turned on in its log.

### Resources

The container's CPU, memory and load; CPU and memory by kind of process
(Skua, game pages, GPU process, the rest of Electron, the desktop); and the
busiest processes. CPU is in percent of one core.

### Message boxes

When a script (or Skua) opens a message box in a tab, such as a report from
`Tools/EvaluateAccount` or a Yes/No question, its card shows **Waiting for
you** and the page opens it in its own window, with the same buttons. Boxes
from several tabs can be open at once. Answering here presses that button in
VibeSkua, and the script goes on. **Later** closes that window only (the badge
opens it again); **Copy text** copies the message. Answered on the VibeSkua
desktop first, it closes here too. While a script runs, the message also goes
to its script log. Needs a VibeSkua with answerable message boxes (the tab
API's `/status` lists `dialogs`; `POST /dialog/answer?id=&button=` answers
one, by the button's index or text).

### Streamer mode

The **Streamer mode** switch in the top bar is for showing the page on a
stream or a screenshot. It only changes this page, in this browser:

- tabs are called "Player 1", "Player 2"..., accounts "Account 1"...;
- account and character names, and room numbers, are masked in the logs;
- every text and number option is hidden in Script options;
- the account name field is hidden in the Accounts dialog.

Turning it on also offers to turn on the game's own Streamer Mode in every
tab, which hides the names in the game and on the VibeSkua desktop.

### Tips

- **Moving a dialog:** drag it by its title (the log window by its top bar) to
  see what is behind it. Several dialogs can be open at once, and the one
  pressed last sits on top. It opens in the middle again next time.

- **Resizing a dialog:** drag its bottom-right corner. The log window keeps
  the log filling the new size.

- **Timing-heavy scripts** (some Ultras, such as Ultra Speaker) need every tab
  to answer fast. Keep all tabs in Headless Mode while they run, and don't
  keep one open on the desktop: the tab on screen spends its time drawing, and
  every Skua call to it waits.

## Setting it up

VibeSkua needs its tab host API published, with a token
([DOCKER.md](../DOCKER.md#advanced-control-api-and-devtools)):

```yaml
services:
  vibeskua:
    # ... as before, plus:
    environment:
      SKUA_HOST_API_PREFIX: "http://+:8789/"
      SKUA_API_TOKEN: "${SKUA_API_TOKEN}"

  vibeskua-manager:
    image: ghcr.io/jenangmaker/vibeskua-manager:latest
    container_name: vibeskua-manager
    environment:
      MANAGER_USER: "admin"
      MANAGER_PASSWORD: "${MANAGER_PASSWORD}"
      VIBESKUA_URL: "http://vibeskua:8789"     # same compose project: by service name
      VIBESKUA_TOKEN: "${SKUA_API_TOKEN}"
    ports:
      - "192.168.1.10:3040:3040"              # a LAN address
    restart: unless-stopped
```

with an `.env` file next to it:

```
SKUA_API_TOKEN=<a long random string, e.g. openssl rand -hex 32>
MANAGER_PASSWORD=<your login password>
```

Then open `http://192.168.1.10:3040`. In the same compose project VibeSkua's
port 8789 needs no publishing; for a manager on another host, publish it on a
LAN address (`"192.168.1.10:8789:8789"`) and point `VIBESKUA_URL` there.

## Settings

| Variable | Default | What |
| :--- | :--- | :--- |
| `MANAGER_PASSWORD` | (required) | The login password. It does not start without one. |
| `MANAGER_USER` | `admin` | The login name. |
| `VIBESKUA_URL` | `http://127.0.0.1:8789` | VibeSkua's tab host API. |
| `VIBESKUA_TOKEN` | | VibeSkua's `SKUA_API_TOKEN`. |
| `PORT` | `3040` | Where the page is served. |
| `MANAGER_ALLOW` | `lan` | Who may connect: `lan` (private, loopback, link-local and 100.64/10 addresses, which covers Tailscale), `any`, or a comma list of addresses and ranges (`lan,203.0.113.7`). |
| `MANAGER_TRUST_PROXY` | `0` | `1` behind a reverse proxy: take the client address and https from `X-Forwarded-For` / `X-Forwarded-Proto`. |
| `MANAGER_SECURE_COOKIE` | `0` | `1`: the session cookie is only sent over https. Automatic behind a proxy that says https. |
| `MANAGER_SESSION_HOURS` | `12` | How long a login lasts. |
| `GAME_CACHE_MB` | `64` | Memory for the game art the Preview draws (fetched from game.aq.com, see Security). |
| `THUMB_DIR` | a temporary folder | Where the Preview's item pictures are kept (each is drawn once, in the browser). Mount a folder here to keep them across image updates. |
| `THUMB_CACHE_MB` | `50` | Disk space for those pictures; the oldest go first. |

## Security

Whoever logs in controls every account in the instance, so:

- **Keep it on your LAN** (the default refuses other addresses), or reach it
  through a VPN such as Tailscale. Behind a reverse proxy on the internet you
  must set `MANAGER_ALLOW=any` and `MANAGER_TRUST_PROXY=1`: then the password
  is all that stands in the way, so make it long and serve it over https only.
- **Logins:** five wrong passwords lock that address out for 15 minutes.
  Sessions are kept in memory: restarting the manager logs everyone out.
- **The page:** a strict Content-Security-Policy, no third-party code, an
  HttpOnly SameSite=Strict session cookie, and every API call must carry a
  header other sites cannot send.
- **The Preview** runs Ruffle (a pinned release, served by the manager, put
  in the image at build time) and AQW's character viewer. The manager fetches
  the viewer and the item art (`.swf` files under `/game/gamefiles/`, for a
  logged-in session only) from game.aq.com, so the manager needs internet
  access to it; your browser does not. The viewer may call the page's
  functions (Flash ExternalInterface, which it needs to start); it only
  registers two callbacks.
- **The log** (`docker logs vibeskua-manager`) records logins, failed logins
  and every action taken (method and path, never request bodies, which carry
  passwords).

## Running it without Docker

Node 22 or newer, no packages to install:

```bash
cd manager
MANAGER_PASSWORD=... VIBESKUA_URL=http://192.168.1.10:8789 VIBESKUA_TOKEN=... node server.js
```

The Preview needs Ruffle in `public/ruffle` (the Dockerfile puts it there):

```bash
cd manager && npm pack @ruffle-rs/ruffle@0.7.1 && tar xzf ruffle-rs-ruffle-0.7.1.tgz
mkdir -p public/ruffle && cp package/*.js package/*.wasm public/ruffle/ && rm -rf package ruffle-rs-ruffle-0.7.1.tgz
```
