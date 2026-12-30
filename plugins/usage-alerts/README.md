# Usage Alerts for Claude Code

See how much of your Claude limits is used, how much is left, and when they reset. Get an alert before you run out, and let your group know too.

```
5h ███░░░░░░░ 30% used, 70% left, resets in 2h 29m   Week █░░░░░░░░░ 10% used, 90% left, resets in 4d 15h
```

- **Usage bar** above the message box, for the 5-hour and weekly limits
- **Alerts** at 50, 75, 90 and 100%, or any levels you choose, and when a limit resets
- **Group chat** on Slack, Discord or Telegram, so everyone sees each person's alerts
- **Team board** on Discord: one message that updates itself and shows who has Claude left
- **Daily summary** every morning and evening, at 9 AM and 6 PM or the times you choose
- **Your own message**, added to every alert you send to the group, or typed when you share

## Install

You need Claude Code 2.1.326 or later and a Claude subscription. You don't need Python, Node.js or anything else. In Claude Code, run:

```
/plugin install usage-alerts --marketplace tsuhani-19/usage-alerts
```

Fill in your name and, if you want group alerts, the group chat link. If the questions don't appear, or to change an answer later, run `/plugin configure usage-alerts@usage-alerts`. Then restart Claude Code and run `/usage-alerts test` to check it works.

### Get a group chat link

One person makes it, and everyone in the group uses the same one. Anyone who has the link can post to the group, so share it privately.

- **Slack:** create an app at api.slack.com/apps, turn on Incoming Webhooks, add one to your channel and copy its link.
- **Discord:** in your server, open Server Settings, Integrations, Webhooks, then New Webhook and copy its link.
- **Telegram:** message @BotFather to make a bot, and add the bot to your group. Paste the bot token as the group chat link, and fill in the group's ID too.

On a Mac or Linux, you can connect Discord with a script that checks the link before saving it. Download this repository, then run `bash connect-discord.sh` in its folder.

## Team board (Discord)

Everyone who connects the same Discord link shares one message in the channel, and it keeps itself up to date:

> **📋 Who has Claude left?**
> 🟢 **Priya**: 82% left · 2 minutes ago
> 🟢 **Tsuhani**: 78% left · 5 minutes ago
> 🟠 **Rahul**: 24% left, resets in 2 days · 1 hour ago
> ⛔ **Aman**: 0% left, resets in 3 hours · 4 minutes ago
>
> 💡 Best person for a big task now: **Priya**

- The number is the limit closest to running out, 5-hour or weekly.
- The board appears after the first person's plugin sees their usage. Pin it in Discord so it's easy to find.
- Changes show within about a minute while that person's Claude Code is open. Someone not seen for 7 days leaves the board.
- Everyone needs a different name, because people are told apart by it.
- To stay off the board, turn off **Show me on the team board** in the settings.
- It helps you choose **who does a task**. Don't use someone else's Claude account: Anthropic doesn't allow it.

**How it works without a server:** the message itself is the database. Each plugin reads it, updates its own line and writes it back. The webhook's name stores which message is the board, so Discord's settings show a name like `Usage board 1234567890`. Please don't rename it. If two people write at the same moment and a line is lost, each plugin checks a minute later and puts its own line back.

## What is sent, and when

| Message | How it's sent |
|---|---|
| Usage reaches one of your levels | Automatically, once per level until the limit resets |
| A limit resets | Automatically, if you had an alert before the reset |
| Team board | Updates itself, without sending a new message |
| Morning and evening summary | Automatically, at 9 AM and 6 PM on your computer's clock |
| Your usage with a message, such as "Please stop using Claude now" | When you run `/usage-alerts share` |

Everyone who installs the plugin sends alerts about their own usage, under their own name. People who only want to read the alerts just need to be in the group chat.

## Settings

Run `/plugin configure usage-alerts@usage-alerts` in Claude Code. Each person has their own settings.

| Setting | Example |
|---|---|
| Your name | `Asha` |
| Your message, added to every alert the group gets from you | `Please save heavy tasks for later` |
| Group chat link | A Slack or Discord webhook link, or a Telegram bot token |
| Telegram group ID | `-1001234567890`, for Telegram only |
| Alert at these percentages | `10, 15, 25, 50, 75, 90, 100` |
| Daily summary times | `9 AM, 6 PM`, or `off` |
| Show me on the team board | On or off, for Discord only |
| Show alerts on this computer | On or off |
| Show the usage bar | On or off |

## Commands

Type these inside Claude Code, at the `❯` prompt, not in the normal terminal.

| Command | What it does |
|---|---|
| `/usage-alerts` | Shows your usage and settings |
| `/usage-alerts share` | Posts your usage to the group now |
| `/usage-alerts share <message>` | Posts your usage with a message, such as `/usage-alerts share Big task running until 5 PM` |
| `/usage-alerts board` | Shows who in your group has Claude left, right in Claude Code |
| `/usage-alerts test` | Sends a test alert |

## Good to know

- Each person needs their own Claude account and installs the plugin themselves. Anthropic's terms don't allow sharing one login.
- Usage comes from Claude Code, so it updates while Claude Code is open. If it's closed when a limit resets, the reset message comes when you next open it, or not at all if it's old news.
- The daily summary shows the latest figures Claude Code has. If it's closed at that time, the summary goes out when you open it within the next 4 hours. To stop it, set **Daily summary times** to `off`.
- API key accounts have no plan limits, so there is nothing to show.

## Privacy

The plugin reads only your limit percentages and reset times. It never reads your prompts, code or login. If you connect a group, it sends the name you chose, any message you add, those percentages and the reset times to that chat, and nothing to anyone else. Claude Code keeps the link in its credential store.

## Why JavaScript?

This plugin runs inside Claude Code, and Claude Code loads this kind of plugin code only as JavaScript or TypeScript. That is what lets it draw the usage bar, read your limits and add commands. It also means nobody has to install Python.

| File | What it does |
|---|---|
| `plugins/usage-alerts/hooks/core.js` | Decides when to alert and what to say |
| `plugins/usage-alerts/hooks/board.js` | Keeps the team board, and settles clashes when people write at once |
| `plugins/usage-alerts/hooks/register.js` | Connects those rules to Claude Code and the group chat |
| `plugins/usage-alerts/.claude-plugin/plugin.json` | Name, version and settings |
| `tests/usage-alerts.test.mjs` | Automated tests |

## Update

Run `claude plugin update usage-alerts@usage-alerts` in your terminal, then restart Claude Code.

## Develop

`npm test` runs the tests, and needs Node.js 20 or later. `claude plugin validate --strict plugins/usage-alerts` checks the plugin.
