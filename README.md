# Studio Follow

> Follow the studios and people behind your favourite anime.

Studio Follow adds its own page where you follow studios, directors, original creators and series composers, and see everything new they make. You can also search every studio on AniList and browse all the anime a studio released.

| | |
| --- | --- |
| **ID** | `studio-follow` |
| **Author** | Naluks |
| **Language** | Multi-language, written in JavaScript |
| **Manifest URL** | `https://raw.githubusercontent.com/Naluks/seanime-studio-follow/main/studio-follow.json` |
| **Website** | https://github.com/Naluks/seanime-studio-follow |

## Features

- **New & upcoming** - recent, airing and upcoming anime from everyone you follow. Anime already on your list are hidden unless you tick *Show anime already on my list*.
- **Suggestions** - studios and staff found in your highest rated anime (within 15 points of your best score). Press **Follow** on the ones you like.
- **Studios** - search every studio on AniList. Cards show the number of shows, the average score, **how many you watched** and **your average score**. Sort by shows watched, your average, name, shows released or highest average score. **Hover a card to follow it.**
- **Studio page** - click a studio to see all its anime with filters for **Genre, Year, Season, Format, Status, My list (watched / on list / not on list)** and **Sort**, and a **Follow** button.
- **Browse all AniList studios** - tick it on the Studios tab to list every studio on AniList (most favourited first, 24 at a time, with **Load more studios**). Off by default: the tab then shows only the studios of your list.
- **Staff page** - click a director, original creator or composer (Suggestions, Following) to see every anime they worked on with their role, the studios they worked with (click one to open it) and filters for studio, my list and sort. The name opens their AniList page.
- **Suggestions open studio pages** - clicking a studio name in Suggestions or Following opens its page, and Back returns to where you were.
- **Load missing anime** - the studio page lists the shows where the studio is the main studio. The **Load missing anime** button adds every other show it took part in, and anything past the first pages. Added shows follow the sort you picked (Newest by default).
- **Studio name link** - click the studio name on its page to open it on AniList.
- **Following** - everyone you follow, with **Unfollow**.

## Requirements

- **Seanime 3.x** with plugin support (developed and tested on 3.10).
- An **AniList account** logged in to Seanime.
- Patience on the very first run: it loads data slowly on purpose and saves it (see below).

## Recommended companions

- [For You](https://github.com/Naluks/seanime-for-you) for recommendations based on the same favourites.

## Installation

1. In Seanime, open **Extensions**.
2. Click **Add extension** and paste this manifest URL:

   ```
   https://raw.githubusercontent.com/Naluks/seanime-studio-follow/main/studio-follow.json
   ```

3. Click **Find**, then **Install**.
4. Open the plugin's permission prompt and **grant every permission** it lists (see [Permissions](#permissions) for why each one is needed).
5. Reload the page (**Ctrl+R**) so the plugin starts.

**Updating:** Seanime may not update plugins that use the script permission by itself. If a new version is not picked up, remove the plugin and add it again with the same URL, then reload and grant the permissions again.

## Permissions

| Permission | Why it is needed |
| --- | --- |
| `anilist` | Reads your list. |
| `anilist-token`, `database` | Asks AniList about studios and staff with your token (this plugin never changes your list). |
| `dom-script-manipulation` (script permission) | Opens the AniList page of a studio when you click its name. The plugin page cannot open links itself. |
| `storage` | Remembers who you follow and keeps a cache so data is not reloaded on every start. |

## How to use it

1. Click the building icon in Seanime's side bar.
2. Open **Studios**, search a name and hover a card to **Follow** it, or open the studio page and press **Follow**.
3. Check **New & upcoming** for what they are releasing.

## Good to know

### Gentle on AniList
AniList limits how many requests one connection can make, and Seanime itself uses the same limit. So this plugin:
- Waits **25 seconds** after Seanime starts, then works in the background.
- Has a **Pace** menu: **Slow** (one request every 20-40 seconds, default), **Normal** (8-15 s) or **Fast** (3-6 s).
- **Saves everything** (your studios, followed feeds, studio pages) so it is not reloaded each time you open Seanime. **Refresh** only re-checks what your followed studios and staff released.
- Waits longer and longer (2, 4, 8... up to 20 minutes) if AniList says "too many requests".
- Still opens a studio you click quickly.

## Troubleshooting

**"AniList rate limit" keeps showing.** Choose **Slow** pace, close extra Seanime tabs and give it a few minutes. Other plugins and Seanime share the same AniList limit.

## Changelog

- **1.5.1** - Fixed the page flickering / cards shaking on long lists (the page no longer shows its own scrollbar, which could make the layout flip back and forth). Open studio and staff pages are only redrawn when their own data changes.
- **1.5.0** - Staff pages (studios and anime per person), studio names in Suggestions now open the studio page, and anime added by Load missing anime now follow the Newest sort.
- **1.4.0** - Browse all AniList studios (optional), Load missing anime button on studio pages, studio name opens its AniList page (needs the script permission: remove and re-add the plugin, then grant it).
- **1.3.0** - Pace menu and growing waits after a rate limit.
- **1.2.0** - Gentler loading, saved data.
- **1.1.0** - Studios tab, studio pages and filters.
- **1.0.0** - First release.

## More plugins by Naluks

| Plugin | What it does |
| --- | --- |
| [Entry Page Tools](https://github.com/Naluks/seanime-entry-page-tools) | Watch/Continue button, AniList editor, episode tools and skip buttons on every anime page |
| [Sequel Alert](https://github.com/Naluks/seanime-sequel-alert) | Never miss the sequel of an anime you finished |
| [Planning Watch](https://github.com/Naluks/seanime-planning-watch) | A page that reminds you what to start and what to resume |
| [For You](https://github.com/Naluks/seanime-for-you) | Personal recommendations from your highest rated anime |
| [Check Watched Episodes](https://github.com/Naluks/check-watched-episodes) | Green "Watched" marks on the episodes you finished |
| [Exclude Anime on List](https://github.com/Naluks/Remove-anime-already-on-list) | Hide anime you already have from Home carousels |
| [Recently Watched](https://github.com/Naluks/Recently-watched-seanime) | A "Recently watched" row on your Home screen |
| [Hover Redesign](https://github.com/Naluks/seanime-hover-redesign) | A cleaner hover card on every poster |

---
Made by [Naluks](https://github.com/Naluks). Found a bug or have an idea? [Open an issue](https://github.com/Naluks/seanime-studio-follow/issues).
