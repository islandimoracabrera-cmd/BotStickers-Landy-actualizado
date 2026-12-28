# botstickers with sound

[Español](README.md) | **English**

WhatsApp bot for making stickers. It runs on Termux and Windows.

The bot replies in Spanish, and the commands are the same in every language.

<details>
<summary><b>Is this bot safe? (tap to see)</b></summary>

Yes, it's not a virus. Everything it includes is plain text files with code,
so you can open them and read what they do.

#### What it does

- Connects to your WhatsApp as a linked device, just like WhatsApp Web.
- Replies to authorized commands. It can also send welcome/goodbye
  messages, daily greetings, or scheduled deliveries if the owner enables
  those features; it does not post statuses on its own.
- The owner commands (!grupos, !privado, !limite, !listagrupos, !permitir,
  !quitar and !paquete) only work from your personal number. If someone else sends
  them, the bot doesn't answer.
- The owner can manage up to ten secondary accounts from the primary account.
  Secondary accounts run public commands and automations in allowed groups;
  full menus and account management remain restricted to the owner on the primary.
- Turns the photos and videos people send into stickers, and deletes the
  temporary files by itself.

#### What it doesn't do

- It doesn't upload your files to its own analysis or storage service.
  Link-based stickers contact the source site; the bot also connects to
  WhatsApp and checks GitHub as described below.
- It doesn't read your phone address book or files outside the bot folder.
- It doesn't ask for passwords or payment details.

#### What it connects to

- During installation, it downloads what it needs from Termux (pkg) and
  npm, which are the official sources.
- yt-dlp and instaloader are separate tools. In Termux, `start.sh` tries
  to install them automatically; on other systems, install them from
  their official sources if you want link-based stickers.
- At startup, it checks GitHub for the current WhatsApp Web version and
  whether a new bot version is available. It downloads an update only after
  you accept it.
- If someone uses `!s <link>`, the bot downloads that video from the
  link's site (TikTok, Facebook, X, YouTube or Pinterest with yt-dlp; Instagram with
  instaloader). It only downloads public videos and doesn't ask for
  your account on any of those sites. Pinterest photos are downloaded
  by the bot directly from Pinterest's image servers.

#### Where your data stays

Your WhatsApp session is saved in the `baileys_auth_info` folder, inside
the bot's folder, and it isn't uploaded anywhere.

To delete it on Android, stop the bot and type this in Termux:

```bash
rm -rf ~/BotStickers-Landy-actualizado/baileys_auth_info
```

The folder is inside Termux's private storage, so it doesn't show up in
the file manager and can't be deleted from there. If you uninstall
Termux, it's deleted too.

On Windows, close the bot and delete the `baileys_auth_info` folder inside
the bot's folder.

You can also log out the session from WhatsApp, in Linked devices.

Secondary sessions and per-account game/reminder data are kept separately under
`data/multi-accounts/<id>/`. Their pairing code and temporary QR are delivered
to the owner's private chat together in one message and are not written to logs.
From the primary private chat, the owner can request `!cuenta <number> <command>`;
for example, `!cuenta 1 !listagrupos`. Accounts are numbered 1–10; their internal IDs are not needed. While an account is waiting to be linked, `!cuenta codigo <number>` requests a fresh code; the new code and original QR are sent together to the owner's private chat. Requests have a 30-second cooldown. Use `!cuenta reconectar <number>` to restart a session whose worker is no longer active.

```text
!cuenta codigo <number>
```

The owner can register a WhatsApp Channel where the primary account has an
ADMIN/OWNER role, then use `!cns` and `!activarcanal <number>` to choose the
global destination. Group members can publish text or compatible attached/
quoted content with `!cn`; it is limited to one post per sender every 24 hours.
The post and attachment are archived locally under `data/whatsapp-channels/`. To reclaim space, stop the bot and remove files from that folder manually. The library cannot reliably enumerate every channel,
so `!cns` lists only registered channels.

`!bh` asks whether to clear local group history and leave groups, and whether to disconnect all, none, or selected secondary accounts. Choose with `!bh grupos si/no` and `!bh cuentas no/todas/1,3`, then confirm with `!bh ejecutar` or cancel with `!bh no`. It does not disconnect the primary account, delete its settings, or stop the bot process. WhatsApp/Baileys cannot enumerate all private chats or erase messages from other participants’ phones. Secondary logout depends on WhatsApp confirmation; on failure the session is retained and the owner is notified.

The primary WhatsApp phone can be temporarily offline because linked devices connect independently. However, WhatsApp says you need to open the primary account at least once every 14 days to keep linked devices connected; it may also disconnect a linked device after 30 days of inactivity. WhatsApp documents a limit of four linked devices per account, so this bot's limit of ten secondary accounts is not guaranteed by WhatsApp. The server/PC or Android device running Termux must stay on, online, and keep the bot process running. If it stops, the bot cannot respond. If a linked session is logged out or unlinked, it must be linked again. Baileys is a third-party library not approved by WhatsApp; WhatsApp warns unofficial apps can lead to temporary or permanent account bans.

Official sources: [About linked devices](https://faq.whatsapp.com/378279804439436) and [Link a device with phone number](https://faq.whatsapp.com/1324084875126592).

Your owner number is saved in `config/owners.json`, and what you choose
with !grupos, !privado, !limite, !permitir and !paquete is saved in
`config/settings.json`. Both files stay on your phone or PC.

#### Things to keep in mind

- WhatsApp doesn't officially allow bots on regular accounts, so there's a
  small risk the number gets banned. If that worries you, use a number
  that isn't your main one.
- It's best if only you or a small group use the bot. The fewer people
  send commands, the lower the risk. With `!privado off` the bot stops
  replying in private chats, and with `!permitir` you can keep it only in
  the groups you choose.
- Type your owner number correctly. Whoever has that number can control the
  owner commands and is exempt from per-user limits; the global cap of 20
  stickers per minute still applies.
- Making the bot's number public is risky. If many people message it, the
  bot sends lots of messages in a row, and WhatsApp may treat it as spam
  and ban the number. If some people also report it, a ban is more likely.
  So if you're going to share it, use a separate number you don't mind
  losing.
- Only download the bot from its creator. If someone gives you a modified
  copy, there's no way to be sure it's the same.
- Never share the `baileys_auth_info` folder: with it, someone could get
  into your WhatsApp.

</details>

## Video tutorial that TikTok removed

https://github.com/user-attachments/assets/dbd03b35-76f3-4806-a1fa-f1958b2dbc60

## Commands

| Command | What it does |
| --- | --- |
| `!s` | Turns a photo or video into a sticker |
| `!s "hola"` | Sticker with the text "hola" at the bottom |
| `!s <link>` | Sticker from a link (TikTok, Facebook, X, YouTube, Instagram or Pinterest), cropped square and centered |
| `!s <link> completo` | Same, but with the whole video centered (not cropped) |
| `!s+a` | Video sticker with sound |
| `!s+a <link>` | Sticker with sound from a link |
| `!toimg` | Converts a replied sticker to a JPEG image |
| `!mp4` | Converts a replied animated sticker to MP4 video |
| `!recortar [barras|blur]` | Converts a replied video to 1:1; crop or preserve full frame with bars/blurred background |
| `!tomp3` | Extracts MP3 audio from replied video/audio |
| `!s-name "pack" "author"` | Changes a sticker's pack name and author |
| `!s-name "pack"` | Changes a sticker's pack name and leaves it with no author |
| `!dcg <link> [duration]` | Downloads up to 720p from a public site supported by yt-dlp (maximum 1024 MiB / 1 GiB per video) |
| `!ytmp3 <link>` | Downloads MP3 audio from an allowed public link |

Send the command together with the photo or video, or as a reply to a
message.

For slow commands, the bot shows `Cargando…` and reacts with `⏳`.
When work finishes, it edits that message to `Listo.` and reacts with `✅`;
if the command fails, it reacts with `❌`.

### Owner commands

The owner is your personal number. The bot asks for it the first time you
start it, after you choose how to link it, and saves it in
`config/owners.json`. Only that number can use these commands. If someone
else sends them, the bot doesn't answer.

The bot always works for the owner, even when it's turned off in groups
or private chats.

| Command | What it does |
| --- | --- |
| `!grupos on` / `!grupos off` | Lets the bot work in groups or not |
| `!privado on` / `!privado off` | Lets the bot work in private chats or not |
| `!limite on` / `!limite off` | Turns the command limit on or off for everyone |
| `!listagrupos` | Shows the groups the bot is in |
| `!permitir <number>` | Makes the bot work only in the groups you allow |
| `!quitar <number>` | Removes a group from the allowed list |
| `!paquete "name" "author"` | Changes the pack and author of the stickers the bot makes |
| `!paquete "name" +n` | Changes the pack and keeps the name of whoever makes the sticker as the author |
| `!paquete "name"` | Changes the pack and leaves the stickers with no author |
| `!paquete reset` | Goes back to the usual pack and author |

The number for `!permitir` and `!quitar` is the one shown in
`!listagrupos`. You can also send `!permitir` or `!quitar` inside the
group, without a number. If no groups are allowed, the bot does not reply
in any group. Add groups with `!permitir` to enable them.

Without `!paquete`, stickers come out with the OPglobalBOT pack and the
name of whoever made them as the author. With `!paquete` they all come out
with the pack and author you choose. Stickers that were already made don't
change.

<details>
<summary><b>Usage limits (tap to see)</b></summary>

The bot limits how many commands each person can send and how often.
That gives WhatsApp fewer reasons to treat it as spam and keeps the phone
from getting overloaded. It also stops a single person from keeping the
bot busy all the time.

These limits matter most if you decide to let more people use the bot,
for example in big groups or if you share its number. If only you or a
small group you trust use it, you'll barely notice them.

| Limit | What happens if someone goes over it |
| --- | --- |
| 3 s between commands | The bot ignores the command |
| 15 s between heavy conversions (`!s+a`, `!mp4`, `!recortar`, `!s <link>`) | The bot ignores the command |
| 10 commands every 10 s per person | It says how long to wait |
| 3 heavy conversions per minute | It says how long to wait |
| 10 stickers per hour per person | It says in how many minutes they can make more |
| 25 commands every 10 s in the same group | It says in the group how long to wait |

The warning is sent only once. Until the time is up, the bot ignores that
person's commands without replying.

None of these limits apply to the owner, and the owner's commands don't
count toward the group limit.

With `!limite off` you turn these limits off for everyone, and with
`!limite on` you turn them back on. Even when they're off, the bot still
waits a little between each message and sticker it sends, and never sends
more than 20 stickers per minute. That can't be turned off, because it's
what protects the number from a ban the most.

</details>

### Stickers from links

Send `!s` or `!s+a` followed by a video link, for example
`!s https://vm.tiktok.com/...`. The bot downloads the video, removes the
black borders and crops it square. If you add `completo`, it doesn't crop
it and the whole video is shown. With `!s+a` the sticker has the video's
sound.

It only accepts links from TikTok, Facebook, X (Twitter), YouTube,
Instagram and Pinterest.
With any other site it replies that it isn't allowed.

From Instagram it accepts public posts and reels. From a carousel it
uses the first photo or video. Stories and private accounts don't work
because they require logging in.

From YouTube it accepts videos and shorts, including `youtu.be` links.
Channels and playlists are not supported.

From Pinterest it accepts video and image pins, including `pin.it`
short links. Whole boards are not supported.

For `!s` from a link, the source video can be up to 512 MiB and the sticker
uses its first 20 seconds. For `!s+a`, the source limit is 80 MiB; the bot
downloads the source and keeps up to 20 seconds of video and 120 seconds of audio.

**Links:** `!s <link>` needs [yt-dlp](https://github.com/yt-dlp/yt-dlp) for TikTok,
Facebook, X, YouTube and Pinterest, and [instaloader](https://instaloader.github.io/) for Instagram. Both
are optional: without them, everything else works the same.

Copy and paste each line separately.

Termux:

```
pkg install -y yt-dlp python
```

```
pip install instaloader
```

Windows (cmd or PowerShell):

```
winget install yt-dlp.yt-dlp
pip install instaloader
```

Linux: install the `yt-dlp` package with your system's package manager, then:

```
pip install instaloader
```

You can also put the executables in `bin/yt-dlp` and `bin/instaloader`,
or set their paths with the `YTDLP_PATH` and `INSTALOADER_PATH` variables.

## Performance

<details>
<summary><b>Bot speed (tap to see)</b></summary>

The bot makes the stickers on the same phone or PC where you installed
it, so the speed depends on that device. On a low-end phone, stickers
take longer than on a high-end phone or a PC.

Photos come out fast on almost any device. Videos take longer, because
the bot converts them several times, lowering the quality each time,
until the sticker is as small as WhatsApp allows. `!s+a` takes a bit
longer because it also extracts the audio. With a link, it first has to
download the video, so your internet speed matters too.

The bot converts up to 3 videos at a time. If more arrive, they wait
their turn, and the bot tells each person how many files are ahead of
theirs. If a conversion takes more than 2 minutes, the bot cancels it and
says it took too long. If more than 30 are waiting, it reacts with 🕐 and
doesn't make that sticker. The owner's videos don't wait in line: they go
first as soon as a spot frees up and never get 🕐.

On Termux you can change how many it converts at a time when you start
the bot. On a high-end phone you can raise it to 5:

```bash
cd ~/BotStickers-Landy-actualizado && FFMPEG_MAX_CONCURRENT=5 bash start.sh
```

If your phone is low-end and Termux closes by itself while making
stickers, lower it to 1 with `FFMPEG_MAX_CONCURRENT=1`.

To make it faster:

- Turn off battery saving for Termux. If it's on, Android may slow the
  bot down or close it.

</details>

# THE NUMBER MUST BE WRITTEN ALL TOGETHER, WITH THE COUNTRY CODE AND NO SPACES, FOR EXAMPLE:
+502 1234 5678 : (This must not have spaces)
+50212345678 : (This is how it should look)
## Termux

### Install

Install Termux from [F-Droid](https://f-droid.org/packages/com.termux/),
[GitHub](https://github.com/termux/termux-app/releases) or the
[Play Store](https://play.google.com/store/apps/details?id=com.termux)
and type:

```bash
pkg update -y && pkg upgrade -y && pkg install -y git && git clone https://github.com/islandimoracabrera-cmd/BotStickers-Landy-actualizado ~/BotStickers-Landy-actualizado && cd ~/BotStickers-Landy-actualizado && bash start.sh
```

The first time, it installs everything it needs and asks how to link the
bot: `1` with a code or `2` with a QR. It then asks for the owner's number and
how long the linked account may be used (1–2000 days). The timer starts when
WhatsApp connects. When it expires, the bot tries to log out, deletes its local
credentials and stops the Termux auto-restart. If Termux was off at expiry,
remove the old device manually under WhatsApp > Linked devices before linking
again. Without an interactive terminal, it uses 365 days by default; set
`BOT_SESSION_DAYS` to change that.

### Stop the bot

Press `CTRL` + `C` to update and reconnect the bot without closing Termux.
At the validity prompt, enter 1–2000 to change the term, press Enter to keep
the current expiration, or type `salir` to stop without reconnecting.

If Android closed Termux and the bot keeps replying even though you can't
see its session anymore, stop it with:

```bash
pkill -f start.sh; pkill -f "node index.js"
```

To close Termux completely, type `exit` or tap "Exit" in the Termux
notification.

### Start the bot again

```bash
cd ~/BotStickers-Landy-actualizado && npm start
```

You don't need to link it again: the session stays saved in the
`baileys_auth_info` folder.

On Termux/Linux, `npm start` uses `start.sh`. If the bot was still running
from this same folder, the script closes that copy before starting, avoiding
two connections with the same session.

### Update the bot

On Termux, pressing Ctrl+C stops the bot process, checks GitHub and attempts
`git pull --ff-only`. It then asks whether to change the account's validity:
enter an integer from 1 to 1000 to start that term when WhatsApp reconnects,
press Enter to keep the current expiration date, or type `salir` to stop. The script restarts the bot
inside the same Termux session and reconnects with the saved WhatsApp session;
you do not need to link the account again. Once connected, the bot sends the
owner a private message with the remaining days and expiration date. If Git
cannot update, it keeps local files and restarts the installed version. If
dependency installation fails, review the error and run `bash start.sh` again
after fixing it.

You don't lose the session or your settings: the `baileys_auth_info`
folder, `config/owners.json` and `config/settings.json` aren't touched
when updating.

### Error 440 or connection problems

Code 440 (`connectionReplaced`) means WhatsApp replaced this connection
because another bot instance is using the same session. Do not delete
`baileys_auth_info` or relink for a 440. Stop bot copies in every Termux
session, folder, or server, then start only one copy from the correct folder:

```bash
cd ~/BotStickers-Landy-actualizado && npm start
```

If 440 continues, check processes with `ps -A | grep -E 'node|bash'` and stop
bot processes running from other folders.

### Logged out or link again

Only if WhatsApp says the session was logged out (for example, code 401) and
the device is no longer linked, delete the session and link it again:

```bash
rm -rf ~/BotStickers-Landy-actualizado/baileys_auth_info
cd ~/BotStickers-Landy-actualizado && npm start
```

### Remove the bot completely

1. Stop the bot.
2. Log out the session in WhatsApp (the steps are further down, in
   "Log out the linked device").
3. Delete the bot's folder:

   ```bash
   rm -rf ~/BotStickers-Landy-actualizado
   ```

4. Optional: if you don't use Node.js or ffmpeg for anything else, you
   can remove them too:

   ```bash
   pkg uninstall -y nodejs-lts ffmpeg
   ```


## Windows

### Install

1. Install [Node.js](https://nodejs.org) (version 20 or newer).
2. Install ffmpeg. In PowerShell or CMD:

   ```
   winget install Gyan.FFmpeg
   ```

3. Download the bot from Code > Download ZIP and unzip it.
4. Open `iniciar.bat`. The first time, it installs the dependencies and
   asks how to link the bot, just like on Termux.

### Stop the bot

Close the `iniciar.bat` window. You can also press `Ctrl` + `C` and, when
it asks "¿Desea terminar el trabajo por lotes?" ("Terminate batch job?"),
type `S` (or `Y`) and Enter.

### Start the bot again

Open `iniciar.bat` again. You don't need to link it again.

### Update the bot

Stop the bot, download the ZIP again and unzip it. Copy the
`baileys_auth_info` folder and `config/owners.json`, `config/settings.json`,
and `config/session-license.json` if present from the old folder into the
new one. Copy `data/` too if you want to preserve secondary accounts and
their data. Keep these folders and files private. Then open `iniciar.bat`.
If `config/session-license.json` is missing, the local usage period may be
configured again when the bot starts.

### Connection problems or linking again

If the bot doesn't connect, keeps disconnecting, or you logged out the
session in WhatsApp, stop the bot, delete the `baileys_auth_info` folder
and open `iniciar.bat` again.

### Remove the bot completely

1. Stop the bot.
2. Log out the session in WhatsApp (the steps are below).
3. Delete the folder where you unzipped the bot.
4. Optional: if you don't use Node.js or ffmpeg for anything else,
   uninstall Node.js from Settings > Apps, and ffmpeg with:

   ```
   winget uninstall Gyan.FFmpeg
   ```

## Log out the linked device

This disconnects the bot from your WhatsApp. It's useful if you won't use
it anymore, if you think someone else has your session, or if you want to
link another number.

1. Open WhatsApp on your phone.
2. On Android, tap the three dots (⋮) at the top right. On iPhone, go to
   Settings.
3. Go to Linked devices.
4. Tap the bot's device and then Log out.

After this the bot can't get in anymore. If you start it, it will show
"Sesión cerrada por WhatsApp". To use it again, follow the steps in
"Connection problems or linking again" for Termux or Windows.

If you change phones or link the bot again, also remove the old device
from Linked devices.
