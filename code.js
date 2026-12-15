/// <reference path="./plugin.d.ts" />
/// <reference path="./app.d.ts" />
/// <reference path="./core.d.ts" />

function init() {
    $ui.register((ctx) => {
        const ICON = "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><path d=\"M3 21h18\"/><path d=\"M5 21V8l7-5 7 5v13\"/><path d=\"M9 21v-6h6v6\"/><path d=\"M12 9v.01\"/></svg>"
        const MEDIA_TTL = 7 * 24 * 3600 * 1000
        const FEED_TTL = 24 * 3600 * 1000
        const STATS_TTL = 7 * 24 * 3600 * 1000
        const STUDIO_PAGE_TTL = 6 * 3600 * 1000
        const TOP_LIMIT = 30
        const PACES = { slow: [20000, 40000], normal: [8000, 15000], fast: [3000, 6000] } // ms between background requests (random in the range)
        const FAST_GAP = 3000 // for what you ask for yourself (opening a studio)
        const START_DELAY = 25000 // let Seanime finish its own start-up requests first
        const RATE_PAUSE = 120000 // doubles every time it happens again, up to 20 minutes

        // ---------------------------------------------------------------- storage
        function load(key, fallback) {
            try {
                const v = $storage.get(key)
                return v === undefined || v === null ? fallback : v
            }
            catch (e) { return fallback }
        }
        let follows = load("follows", { studios: {}, staff: {} })
        if (!follows.studios) follows.studios = {}
        if (!follows.staff) follows.staff = {}
        let prefs = Object.assign({ showOnList: false, pace: "slow", browseAll: false }, load("prefs", {}))
        if (!PACES[prefs.pace]) prefs.pace = "slow"
        let cache = load("cache", {}) // key -> { at, data }
        let studioOf = load("studioOf", {}) // media id -> [[studio id, name]]
        function saveFollows() { $storage.set("follows", follows) }
        function savePrefs() { $storage.set("prefs", prefs) }
        function saveCache() {
            try { $storage.set("cache", cache) } catch (e) { console.warn("studio-follow: could not save the cache", e) }
        }
        function saveStudioOf() {
            try { $storage.set("studioOf", studioOf) } catch (e) { console.warn("studio-follow: could not save the studio list", e) }
        }

        function getToken() {
            try { return String($database.anilist.getToken() || "") }
            catch (e) { return "" }
        }
        function gql(query, variables) {
            const res = $anilist.customQuery({ query: query, variables: variables }, getToken())
            if (res && res.errors && res.errors.length) throw new Error(String(res.errors[0].message))
            return res && res.data ? res.data : res
        }
        function msg(e) { return String(e && e.message ? e.message : e) }

        // ---------------------------------------------------------------- your list
        function collectionEntries() {
            const out = []
            const col = $anilist.getAnimeCollection(false)
            const lists = col && col.MediaListCollection && col.MediaListCollection.lists ? col.MediaListCollection.lists : []
            for (let i = 0; i < lists.length; i++) {
                const entries = lists[i] && lists[i].entries ? lists[i].entries : []
                for (let j = 0; j < entries.length; j++) if (entries[j] && entries[j].media) out.push(entries[j])
            }
            return out
        }

        function topRated() {
            const rated = collectionEntries().filter((e) => Number(e.score) > 0 && ["COMPLETED", "CURRENT", "REPEATING", "PAUSED"].indexOf(String(e.status)) > -1)
            rated.sort((a, b) => Number(b.score) - Number(a.score))
            const best = Number(rated[0] && rated[0].score) || 0
            let cut = rated.filter((e) => Number(e.score) >= best - 15)
            if (cut.length < 8) cut = rated.slice(0, 8)
            return cut.slice(0, TOP_LIMIT).map((e) => ({ id: Number(e.media.id), title: String((e.media.title && (e.media.title.userPreferred || e.media.title.romaji)) || e.media.id), score: Number(e.score) }))
        }

        function listMap() {
            const map = {}
            collectionEntries().forEach((e) => {
                map[Number(e.media.id)] = { st: String(e.status || ""), score: Number(e.score) || 0, progress: Number(e.progress) || 0 }
            })
            return map
        }

        // ---------------------------------------------------------------- AniList fetchers
        const MEDIA_FIELDS = "id title{userPreferred} coverImage{large} format status season seasonYear startDate{year month day} meanScore"
        const KEY_ROLE = /^(Director|Original Creator|Series Composition)\b/i

        function fetchMediaBatch(ids) {
            let body = ""
            ids.forEach((id, i) => {
                body += "m" + i + ":Media(id:" + Number(id) + ",type:ANIME){id studios(isMain:true){nodes{id name}} staff(perPage:12,sort:RELEVANCE){edges{role node{id name{full}}}}} "
            })
            const data = gql("query{" + body + "}", {})
            const out = {}
            ids.forEach((id, i) => {
                const m = data && data["m" + i]
                const studios = []
                const staff = []
                if (m) {
                    ;((m.studios && m.studios.nodes) || []).forEach((s) => { if (s) studios.push({ id: Number(s.id), name: String(s.name) }) })
                    ;((m.staff && m.staff.edges) || []).forEach((e) => {
                        if (e && e.node && KEY_ROLE.test(String(e.role || ""))) staff.push({ id: Number(e.node.id), name: String(e.node.name && e.node.name.full), role: String(e.role).replace(/\s*\(.*$/, "") })
                    })
                }
                out[id] = { studios: studios, staff: staff }
            })
            return out
        }

        // Only the studios of the shows on your list (for your own stats on the Studios tab)
        function fetchStudiosOnly(ids) {
            let body = ""
            ids.forEach((id, i) => { body += "m" + i + ":Media(id:" + Number(id) + ",type:ANIME){id studios(isMain:true){nodes{id name}}} " })
            const data = gql("query{" + body + "}", {})
            const out = {}
            ids.forEach((id, i) => {
                const m = data && data["m" + i]
                out[id] = ((m && m.studios && m.studios.nodes) || []).filter(Boolean).map((s) => [Number(s.id), String(s.name)])
            })
            return out
        }

        function slimMedia(n) {
            return {
                id: Number(n.id),
                title: String((n.title && n.title.userPreferred) || "Anime " + n.id),
                cover: String((n.coverImage && n.coverImage.large) || ""),
                format: String(n.format || ""),
                status: String(n.status || ""),
                season: String(n.season || ""),
                year: Number(n.seasonYear || (n.startDate && n.startDate.year) || 0),
                date: n.startDate && n.startDate.year ? [n.startDate.year, n.startDate.month || 0, n.startDate.day || 0] : null,
                score: Number(n.meanScore) || 0,
                genres: (n.genres || []).map(String),
            }
        }

        function fetchStudio(id) {
            const data = gql("query($id:Int){Studio(id:$id){id name media(sort:START_DATE_DESC,isMain:true,perPage:14){nodes{" + MEDIA_FIELDS + "}}}}", { id: id })
            const s = data && data.Studio
            if (!s) throw new Error("studio not found")
            return { name: String(s.name), media: ((s.media && s.media.nodes) || []).filter(Boolean).map(slimMedia) }
        }

        function fetchStaff(id) {
            const data = gql("query($id:Int){Staff(id:$id){id name{full} staffMedia(type:ANIME,sort:START_DATE_DESC,perPage:16){edges{staffRole node{" + MEDIA_FIELDS + "}}}}}", { id: id })
            const s = data && data.Staff
            if (!s) throw new Error("staff not found")
            const media = []
            ;((s.staffMedia && s.staffMedia.edges) || []).forEach((e) => {
                if (e && e.node && KEY_ROLE.test(String(e.staffRole || ""))) {
                    const m = slimMedia(e.node)
                    m.role = String(e.staffRole).replace(/\s*\(.*$/, "")
                    media.push(m)
                }
            })
            return { name: String(s.name && s.name.full), media: media }
        }

        // Global numbers of studios: how many shows it made and the average score of its 25 most popular ones
        const STAT_FIELDS = "id name favourites media(isMain:true,perPage:25,sort:POPULARITY_DESC){pageInfo{total} nodes{meanScore}}"
        function statOf(s) {
            const nodes = (s.media && s.media.nodes) || []
            let sum = 0
            let n = 0
            nodes.forEach((m) => { if (m && Number(m.meanScore) > 0) { sum += Number(m.meanScore); n++ } })
            return { total: Number(s.media && s.media.pageInfo && s.media.pageInfo.total) || 0, avg: n ? Math.round((sum / n) * 10) / 10 : 0, fav: Number(s.favourites) || 0 }
        }
        function fetchStats(ids) {
            let body = ""
            ids.forEach((id, i) => { body += "s" + i + ":Studio(id:" + Number(id) + "){" + STAT_FIELDS + "} " })
            const data = gql("query{" + body + "}", {})
            const out = {}
            ids.forEach((id, i) => { if (data && data["s" + i]) out[id] = statOf(data["s" + i]) })
            return out
        }
        function searchStudios(q) {
            const data = gql("query($q:String){Page(perPage:12){studios(search:$q,sort:SEARCH_MATCH){" + STAT_FIELDS + "}}}", { q: q })
            const list = (data && data.Page && data.Page.studios) || []
            return list.filter(Boolean).map((s) => Object.assign({ id: Number(s.id), name: String(s.name) }, statOf(s)))
        }

        // ---------------------------------------------------------------- background queue (one request per tick, spaced out)
        const queue = []
        let pumping = false
        let progress = { done: 0, total: 0 }
        let lastError = ""
        const failedAt = {}

        function fresh(key, ttl) {
            const c = cache[key]
            return !!(c && Date.now() - c.at < ttl)
        }
        function enqueue(job, first) {
            if (queue.some((j) => j.key === job.key)) return
            if (failedAt[job.key] && Date.now() - failedAt[job.key] < 10 * 60 * 1000) return
            if (first) queue.unshift(job)
            else queue.push(job)
            progress.total++
            pump()
        }
        let pausedUntil = 0
        let pauseLen = 0
        let lastReq = 0
        function gapMs(job) {
            if (job && job.fast) return FAST_GAP
            const r = PACES[prefs.pace]
            return r[0] + Math.floor(Math.random() * (r[1] - r[0]))
        }
        let sinceSave = 0
        function isRateLimit(e) {
            return /429|too many|rate.?limit|slow down/i.test(msg(e))
        }
        function pump() {
            if (pumping) return
            pumping = true
            publish()
            const step = () => {
                const job = queue[0]
                if (!job) {
                    pumping = false
                    progress = { done: 0, total: 0 }
                    saveCache()
                    saveStudioOf()
                    publish()
                    return
                }
                if (Date.now() < pausedUntil) {
                    ctx.setTimeout(step, Math.min(5000, pausedUntil - Date.now() + 50))
                    return
                }
                // wait for our turn: the gap since the last request depends on the pace chosen
                if (!job.gap) job.gap = gapMs(job)
                const need = job.gap - (Date.now() - lastReq)
                if (need > 0) {
                    ctx.setTimeout(step, Math.min(need, 5000))
                    return
                }
                queue.shift()
                lastReq = Date.now()
                try {
                    job.run()
                    lastError = ""
                    waiting = false
                    pauseLen = 0
                }
                catch (e) {
                    if (isRateLimit(e)) {
                        // AniList asked us to slow down: put the job back and wait, nothing else is requested meanwhile
                        queue.unshift(job)
                        pauseLen = Math.min(pauseLen ? pauseLen * 2 : RATE_PAUSE, 20 * 60 * 1000)
                        pausedUntil = Date.now() + pauseLen
                        waiting = true
                        lastError = "AniList rate limit, waiting " + Math.round(pauseLen / 60000) + " minutes before going on"
                        console.warn("studio-follow: rate limited, pausing")
                    }
                    else {
                        failedAt[job.key] = Date.now()
                        lastError = msg(e)
                        console.warn("studio-follow: request failed (" + job.key + ")", e)
                    }
                }
                if (!waiting) progress.done++
                if (++sinceSave >= 4) { sinceSave = 0; saveCache(); saveStudioOf() }
                publish()
                ctx.setTimeout(step, 2000)
            }
            ctx.setTimeout(step, 30)
        }
        let waiting = false

        // Everything the pages need, asked for in a sensible order
        function planJobs(force) {
            let top = []
            try { top = topRated() } catch (e) { lastError = "could not read your list: " + msg(e) }
            if (force) Object.keys(cache).forEach((k) => { if (k.indexOf("s:") === 0 || k.indexOf("p:") === 0) delete cache[k] })
            const need = top.map((t) => t.id).filter((id) => !fresh("m:" + id, MEDIA_TTL))
            for (let i = 0; i < need.length; i += 8) {
                const ids = need.slice(i, i + 8)
                enqueue({ key: "mb:" + ids.join(","), run: () => {
                    const res = fetchMediaBatch(ids)
                    ids.forEach((id) => {
                        cache["m:" + id] = { at: Date.now(), data: res[id] }
                        studioOf[id] = (res[id].studios || []).map((s) => [s.id, s.name])
                    })
                } })
            }
            Object.keys(follows.studios).forEach((id) => {
                if (!fresh("s:" + id, FEED_TTL)) enqueue({ key: "s:" + id, run: () => { cache["s:" + id] = { at: Date.now(), data: fetchStudio(Number(id)) } } })
            })
            Object.keys(follows.staff).forEach((id) => {
                if (!fresh("p:" + id, FEED_TTL)) enqueue({ key: "p:" + id, run: () => { cache["p:" + id] = { at: Date.now(), data: fetchStaff(Number(id)) } } })
            })
        }

        // The studios of every show on your list, then the global numbers of your top studios
        function planStudiosTab() {
            const map = listMap()
            const missing = Object.keys(map).filter((id) => map[id].st !== "PLANNING" && !studioOf[id])
            for (let i = 0; i < missing.length; i += 10) {
                const ids = missing.slice(i, i + 10)
                enqueue({ key: "so:" + ids.join(","), run: () => {
                    const res = fetchStudiosOnly(ids)
                    ids.forEach((id) => { studioOf[id] = res[id] || [] })
                } })
            }
            const mine = myStudios(map)
            const wanted = mine.slice(0, 48).map((s) => s.id).filter((id) => !fresh("g:" + id, STATS_TTL))
            for (let i = 0; i < wanted.length; i += 6) {
                const ids = wanted.slice(i, i + 6)
                enqueue({ key: "gs:" + ids.join(","), run: () => {
                    const res = fetchStats(ids)
                    ids.forEach((id) => { if (res[id]) cache["g:" + id] = { at: Date.now(), data: res[id] } })
                } })
            }
        }

        // ---------------------------------------------------------------- derived data
        function dateKey(m) {
            const d = m.date
            return d ? d[0] * 10000 + d[1] * 100 + d[2] : 99999999
        }

        function myStudios(map) {
            const by = {}
            Object.keys(studioOf).forEach((mid) => {
                const e = map[mid]
                if (!e || e.st === "PLANNING") return
                ;(studioOf[mid] || []).forEach((s) => {
                    const o = by[s[0]] || (by[s[0]] = { id: s[0], name: s[1], listed: 0, watched: 0, sum: 0, rated: 0 })
                    o.listed++
                    if (e.st === "COMPLETED" || e.st === "REPEATING") o.watched++
                    if (e.score > 0) { o.sum += e.score; o.rated++ }
                })
            })
            return Object.keys(by).map((k) => by[k]).sort((a, b) => b.watched - a.watched || b.listed - a.listed)
        }

        function studioCard(s) {
            const g = cache["g:" + s.id]
            return {
                id: s.id, name: s.name, listed: s.listed, watched: s.watched,
                myAvg: s.rated ? Math.round((s.sum / s.rated) / 10 * 10) / 10 : 0,
                total: g ? g.data.total : 0, avg: g ? g.data.avg : 0, hasStats: !!g,
            }
        }

        function compute() {
            const map = listMap()
            let top = []
            try { top = topRated() } catch (e) {}
            const studios = {}
            const staff = {}
            top.forEach((t) => {
                const c = cache["m:" + t.id]
                if (!c || !c.data) return
                ;(c.data.studios || []).forEach((s) => {
                    const o = studios[s.id] || (studios[s.id] = { id: s.id, name: s.name, count: 0, titles: [] })
                    o.count++
                    if (o.titles.length < 3) o.titles.push(t.title)
                })
                ;(c.data.staff || []).forEach((s) => {
                    const o = staff[s.id] || (staff[s.id] = { id: s.id, name: s.name, role: s.role, count: 0, titles: [] })
                    o.count++
                    if (o.titles.length < 3) o.titles.push(t.title)
                })
            })
            const rank = (m, followed) => Object.keys(m).map((k) => m[k]).filter((o) => !followed[o.id]).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)).slice(0, 14)

            const feed = {}
            const add = (m, source) => {
                if (m.format === "MUSIC") return
                const recent = m.date && m.date[0] >= new Date().getFullYear() - 1
                if (!(m.status === "RELEASING" || m.status === "NOT_YET_RELEASED" || recent)) return
                const o = feed[m.id] || (feed[m.id] = Object.assign({ sources: [], onList: !!map[m.id] }, m))
                if (o.sources.indexOf(source) < 0) o.sources.push(source)
            }
            Object.keys(follows.studios).forEach((id) => {
                const c = cache["s:" + id]
                if (c && c.data) c.data.media.forEach((m) => add(m, c.data.name))
            })
            Object.keys(follows.staff).forEach((id) => {
                const c = cache["p:" + id]
                if (c && c.data) c.data.media.forEach((m) => add(m, c.data.name + (m.role ? " (" + m.role + ")" : "")))
            })
            const rankStatus = { RELEASING: 0, NOT_YET_RELEASED: 1 }
            let items = Object.keys(feed).map((k) => feed[k])
            const hidden = items.filter((i) => i.onList).length
            if (!prefs.showOnList) items = items.filter((i) => !i.onList)
            items.sort((a, b) => {
                const ra = rankStatus[a.status] === undefined ? 2 : rankStatus[a.status]
                const rb = rankStatus[b.status] === undefined ? 2 : rankStatus[b.status]
                if (ra !== rb) return ra - rb
                return ra === 2 ? dateKey(b) - dateKey(a) : dateKey(a) - dateKey(b)
            })
            const mine = myStudios(map).slice(0, 150).map(studioCard)
            return {
                items: items,
                hiddenOnList: hidden,
                showOnList: !!prefs.showOnList,
                browseAll: !!prefs.browseAll,
                suggestStudios: rank(studios, follows.studios),
                suggestStaff: rank(staff, follows.staff),
                followed: {
                    studios: Object.keys(follows.studios).map((id) => ({ id: Number(id), name: follows.studios[id] })),
                    staff: Object.keys(follows.staff).map((id) => ({ id: Number(id), name: follows.staff[id] })),
                },
                followedStudioIds: Object.keys(follows.studios).map(Number),
                mine: mine,
                topCount: top.length,
                pace: prefs.pace,
                loading: pumping,
                progress: progress,
                error: lastError,
                noToken: !getToken(),
            }
        }

        // newest first; shows without a date (not announced yet) count as the newest
        function dateKey(m) { return m.date ? m.date[0] * 10000 + m.date[1] * 100 + m.date[2] : 99999999 }
        function sortNewest(list) { list.sort((a, b) => dateKey(b) - dateKey(a)) }

        // ---------------------------------------------------------------- studio pages
        const studioPages = {} // id -> { id, name, favourites, items, total, loading, done, error, at }

        function loadStudioPage(id, page) {
            enqueue({ key: "sp:" + id + ":" + page, run: () => {
                const data = gql("query($id:Int,$p:Int){Studio(id:$id){id name favourites media(sort:START_DATE_DESC,isMain:true,perPage:50,page:$p){pageInfo{hasNextPage total} nodes{" + MEDIA_FIELDS + " genres}}}}", { id: id, p: page })
                const s = data && data.Studio
                if (!s) throw new Error("studio not found")
                const sp = studioPages[id] || (studioPages[id] = { id: id, name: "", items: [], total: 0, loading: true, done: false, error: "", at: 0 })
                sp.name = String(s.name)
                sp.favourites = Number(s.favourites) || 0
                if (page === 1) sp.items = []
                sp.total = Number(s.media && s.media.pageInfo && s.media.pageInfo.total) || 0
                ;((s.media && s.media.nodes) || []).filter(Boolean).forEach((n) => { if (String(n.format || "") !== "MUSIC") sp.items.push(slimMedia(n)) })
                const more = !!(s.media && s.media.pageInfo && s.media.pageInfo.hasNextPage) && page < 8
                if (more) loadStudioPage(id, page + 1)
                else {
                    sp.loading = false
                    sp.done = true
                    sp.at = Date.now()
                    cache["sp:" + id] = { at: sp.at, data: { name: sp.name, favourites: sp.favourites, total: sp.total, items: sp.items } }
                    const keep = Object.keys(cache).filter((k) => k.indexOf("sp:") === 0).sort((a, b) => cache[b].at - cache[a].at)
                    keep.slice(12).forEach((k) => delete cache[k])
                    saveCache()
                }
                publishStudio(id)
            }, fast: true }, true)
        }

        // The first listing only has the shows where the studio is the main studio, and stops after 8 pages:
        // this one asks for everything the studio took part in and adds what is missing
        function loadMissing(id, page) {
            const sp = studioPages[id]
            if (!sp) return
            sp.extraLoading = true
            enqueue({ key: "spm:" + id + ":" + page, run: () => {
                try {
                    const data = gql("query($id:Int,$p:Int){Studio(id:$id){id media(sort:START_DATE_DESC,perPage:50,page:$p){pageInfo{hasNextPage total} nodes{" + MEDIA_FIELDS + " genres}}}}", { id: id, p: page })
                    const s = data && data.Studio
                    if (!s) throw new Error("studio not found")
                    const have = {}
                    sp.items.forEach((m) => { have[m.id] = 1 })
                    ;((s.media && s.media.nodes) || []).filter(Boolean).forEach((n) => {
                        if (String(n.format || "") === "MUSIC" || have[Number(n.id)]) return
                        have[Number(n.id)] = 1
                        sp.items.push(slimMedia(n))
                        sp.added = (sp.added || 0) + 1
                    })
                    sp.total = Math.max(sp.total, Number(s.media && s.media.pageInfo && s.media.pageInfo.total) || 0)
                    sortNewest(sp.items)
                    const more = !!(s.media && s.media.pageInfo && s.media.pageInfo.hasNextPage) && page < 40
                    if (more) loadMissing(id, page + 1)
                    else {
                        sp.extraLoading = false
                        sp.extra = true
                        sp.at = Date.now()
                        cache["sp:" + id] = { at: sp.at, data: { name: sp.name, favourites: sp.favourites, total: sp.total, items: sp.items, extra: true } }
                        saveCache()
                    }
                }
                catch (e) {
                    if (!isRateLimit(e)) { sp.extraLoading = false; sp.error = msg(e) }
                    throw e
                }
                publishStudio(id)
            }, fast: true }, true)
        }

        // ---------------------------------------------------------------- staff pages
        const staffPages = {} // id -> { id, name, items, total, loading, error, at }

        function loadStaffPage(id, page) {
            enqueue({ key: "st:" + id + ":" + page, run: () => {
                const data = gql("query($id:Int,$p:Int){Staff(id:$id){id name{full} staffMedia(type:ANIME,sort:START_DATE_DESC,perPage:50,page:$p){pageInfo{hasNextPage total} edges{staffRole node{" + MEDIA_FIELDS + " genres studios(isMain:true){nodes{id name}}}}}}}", { id: id, p: page })
                const st = data && data.Staff
                if (!st) throw new Error("staff not found")
                const sp = staffPages[id] || (staffPages[id] = { id: id, name: "", items: [], total: 0, loading: true, error: "", at: 0 })
                sp.name = String((st.name && st.name.full) || sp.name || "Staff " + id)
                if (page === 1) sp.items = []
                sp.total = Number(st.staffMedia && st.staffMedia.pageInfo && st.staffMedia.pageInfo.total) || 0
                const byId = {}
                sp.items.forEach((m) => { byId[m.id] = m })
                ;((st.staffMedia && st.staffMedia.edges) || []).filter((e) => e && e.node).forEach((e) => {
                    const n = e.node
                    const role = String(e.staffRole || "")
                    const mid = Number(n.id)
                    if (byId[mid]) {
                        if (role && byId[mid].roles.indexOf(role) < 0) byId[mid].roles.push(role)
                        return
                    }
                    const m = slimMedia(n)
                    m.roles = role ? [role] : []
                    m.studios = ((n.studios && n.studios.nodes) || []).filter(Boolean).map((x) => ({ id: Number(x.id), name: String(x.name) }))
                    byId[mid] = m
                    sp.items.push(m)
                })
                sortNewest(sp.items)
                const more = !!(st.staffMedia && st.staffMedia.pageInfo && st.staffMedia.pageInfo.hasNextPage) && page < 10
                if (more) loadStaffPage(id, page + 1)
                else {
                    sp.loading = false
                    sp.at = Date.now()
                }
                publishStaff(id)
            }, fast: true }, true)
        }

        function openStaff(id, name) {
            let sp = staffPages[id]
            if (!sp || sp.error || (!sp.loading && Date.now() - sp.at > STUDIO_PAGE_TTL)) {
                sp = staffPages[id] = { id: id, name: name || "", items: [], total: 0, loading: true, error: "", at: 0 }
                loadStaffPage(id, 1)
            }
            publishStaff(id)
        }

        function publishStaff(id) {
            const sp = staffPages[id]
            if (!sp) return
            const map = listMap()
            const items = sp.items.map((m) => {
                const e = map[m.id]
                return Object.assign({}, m, { my: e ? e.st : "", myScore: e ? e.score : 0 })
            })
            const studios = {}
            items.forEach((m) => { m.studios.forEach((x) => {
                const o = studios[x.id] || (studios[x.id] = { id: x.id, name: x.name, count: 0 })
                o.count++
            }) })
            const list = Object.keys(studios).map((k) => studios[k]).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
            let watched = 0
            items.forEach((m) => { if (m.my === "COMPLETED" || m.my === "REPEATING") watched++ })
            staffState.set({
                id: id, name: sp.name, loading: sp.loading, error: sp.error, total: sp.total, items: items,
                studios: list, watched: watched, following: !!follows.staff[id], seq: ++seq,
            })
        }

        function openStudio(id, name) {
            let sp = studioPages[id]
            const saved = cache["sp:" + id]
            if (!sp && saved && Date.now() - saved.at < 24 * 3600 * 1000) {
                sp = studioPages[id] = { id: id, name: saved.data.name, favourites: saved.data.favourites, items: saved.data.items, total: saved.data.total, loading: false, done: true, error: "", at: saved.at, extra: !!saved.data.extra }
            }
            if (!sp || (sp.done && Date.now() - sp.at > STUDIO_PAGE_TTL) || sp.error) {
                sp = studioPages[id] = { id: id, name: name || "", items: [], total: 0, loading: true, done: false, error: "", at: 0 }
                loadStudioPage(id, 1)
            }
            publishStudio(id)
        }

        function publishStudio(id) {
            const sp = studioPages[id]
            if (!sp) return
            const map = listMap()
            const items = sp.items.map((m) => {
                const e = map[m.id]
                return Object.assign({}, m, { my: e ? e.st : "", myScore: e ? e.score : 0 })
            })
            let sum = 0
            let n = 0
            items.forEach((m) => { if (m.score > 0) { sum += m.score; n++ } })
            let watched = 0
            let mySum = 0
            let myN = 0
            items.forEach((m) => {
                if (m.my === "COMPLETED" || m.my === "REPEATING") watched++
                if (m.myScore > 0) { mySum += m.myScore; myN++ }
            })
            studioState.set({
                id: id, name: sp.name, loading: sp.loading, error: sp.error, total: sp.total, items: items,
                avg: n ? Math.round((sum / n) * 10) / 10 : 0,
                watched: watched, myAvg: myN ? Math.round((mySum / myN) / 10 * 10) / 10 : 0,
                following: !!follows.studios[id], seq: ++seq,
                canMore: !sp.loading && !sp.extra && !sp.extraLoading, extraLoading: !!sp.extraLoading, extra: !!sp.extra, added: sp.added || 0,
            })
        }

        // ---------------------------------------------------------------- page
        const wv = ctx.newWebview({
            slot: "screen",
            fullWidth: true,
            autoHeight: true,
            sidebar: { label: "Studio Follow", icon: ICON },
        })
        const dataState = ctx.state(null)
        const studioState = ctx.state(null)
        const staffState = ctx.state(null)
        const searchState = ctx.state({ q: "", results: [], loading: false, error: "" })
        const browseState = ctx.state({ items: [], more: true, loading: false, error: "" })
        let browseItems = []
        let browsePage = 0
        let browseMore = true
        wv.channel.sync("sf:data", dataState)
        wv.channel.sync("sf:studio", studioState)
        wv.channel.sync("sf:staff", staffState)
        wv.channel.sync("sf:search", searchState)
        wv.channel.sync("sf:browse", browseState)
        let seq = 0
        function publish() {
            try {
                const d = compute()
                d.seq = ++seq
                dataState.set(d)
            }
            catch (e) {
                console.warn("studio-follow: could not build the page data", e)
            }
        }

        // This function runs inside the page: it is sent as text
        function sfClient() {
            var D = null, S = null, ST2 = null, SR = null, BR = null, vk = "studio", backTab = "studios"
            var tab = "feed", view = 0, searchQ = "", sortKey = "watched", onlyFollowed = false
            var F = { genre: "", year: "", season: "", format: "", status: "", sort: "new", my: "", studio: "" }
            var $ = function (id) { return document.getElementById(id) }
            function esc(s) { return String(s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" }[c] }) }
            var ST = { RELEASING: ["Airing", "g"], NOT_YET_RELEASED: ["Upcoming", "o"], FINISHED: ["Finished", ""], CANCELLED: ["Cancelled", ""], HIATUS: ["Hiatus", "o"] }
            var MY = { COMPLETED: "Completed", CURRENT: "Watching", PLANNING: "Planning", PAUSED: "Paused", DROPPED: "Dropped", REPEATING: "Rewatching" }
            function when(m) {
                if (!m.date || !m.date[0]) return "TBA"
                var a = [m.date[0]]
                if (m.date[1]) a.push(("0" + m.date[1]).slice(-2))
                if (m.date[2]) a.push(("0" + m.date[2]).slice(-2))
                return a.join("-")
            }
            function isFollowing(id) { return D && D.followedStudioIds.indexOf(id) > -1 }

            function itemHtml(m) {
                var p = ST[m.status]
                return "<div class=\"it\"><img data-a=\"open\" data-id=\"" + m.id + "\" src=\"" + esc(m.cover) + "\" alt=\"\"><div class=\"bd\"><div class=\"ti\" data-a=\"open\" data-id=\"" + m.id + "\">" + esc(m.title) + "</div>"
                    + "<div><span class=\"pill " + (p ? p[1] : "") + "\">" + (p ? p[0] : m.status) + "</span>" + (m.onList ? "<span class=\"pill\">On your list</span>" : "") + "</div>"
                    + "<div class=\"meta\">" + esc(when(m) + (m.format ? " | " + m.format : "") + (m.score ? " | " + m.score + "%" : "")) + "</div>"
                    + "<div class=\"meta\">" + esc(m.sources.join(", ")) + "</div></div></div>"
            }
            function rowHtml(kind, o, follow) {
                return "<div class=\"row\"><div class=\"l\"><div class=\"nm\">" + ("<span class=\"lnk\" data-a=\"" + kind + "\" data-id=\"" + o.id + "\" data-n=\"" + esc(o.name) + "\">" + esc(o.name) + "</span>") + (o.role ? " <span class=\"pill\">" + esc(o.role) + "</span>" : "") + "</div>"
                    + (o.count ? "<div class=\"why\">In " + o.count + " of your top-rated: " + esc((o.titles || []).join(", ")) + "</div>" : "") + "</div>"
                    + "<button data-a=\"" + (follow ? "follow" : "unfollow") + "\" data-k=\"" + kind + "\" data-id=\"" + o.id + "\" data-n=\"" + esc(o.name) + "\">" + (follow ? "Follow" : "Unfollow") + "</button></div>"
            }
            function studioCardHtml(s) {
                var fol = isFollowing(s.id)
                var l = []
                if (s.total) l.push("<span>" + s.total + " shows</span>")
                if (s.avg) l.push("<span>Avg " + s.avg + "%</span>")
                var me = []
                if (s.listed) me.push("<span>You watched " + s.watched + " of " + s.listed + " listed</span>")
                if (s.myAvg) me.push("<span>Your avg " + s.myAvg + "/10</span>")
                return "<div class=\"sc2\" data-a=\"studio\" data-id=\"" + s.id + "\" data-n=\"" + esc(s.name) + "\"><div class=\"sn\">" + esc(s.name) + (fol ? " <span class=\"pill g\">Following</span>" : "") + "</div>"
                    + "<div class=\"st\">" + (l.join("") || "<span class=\"dim\">" + (s.hasStats === false ? "Loading numbers..." : "") + "</span>") + "</div><div class=\"st me\">" + me.join("") + "</div>"
                    + "<button class=\"fbtn\" data-a=\"" + (fol ? "unfollow" : "follow") + "\" data-k=\"studio\" data-id=\"" + s.id + "\" data-n=\"" + esc(s.name) + "\">" + (fol ? "Unfollow" : "Follow") + "</button></div>"
            }
            function options(list, cur, all) {
                return "<option value=\"\">" + all + "</option>" + list.map(function (v) { return "<option value=\"" + esc(v) + "\"" + (String(v) === String(cur) ? " selected" : "") + ">" + esc(v) + "</option>" }).join("")
            }
            function statusLine() {
                var s = ""
                if (D.noToken) s = "<div class=\"note err\">Log in to AniList in Seanime first.</div>"
                else if (D.loading) s = "<div class=\"note\">Loading from AniList... " + D.progress.done + " / " + D.progress.total + "<div class=\"bar\"><i style=\"width:" + (D.progress.total ? Math.round(100 * D.progress.done / D.progress.total) : 0) + "%\"></i></div></div>"
                if (D.error) s += "<div class=\"note err\">Some requests failed: " + esc(D.error) + " (Refresh to retry)</div>"
                $("status").innerHTML = s
            }

            function dk(m) { return m.date ? m.date[0] * 10000 + m.date[1] * 100 + m.date[2] : 99999999 }
            function sortList(list) {
                if (F.sort === "score") list.sort(function (a, b) { return b.score - a.score })
                else if (F.sort === "old") list.sort(function (a, b) { return dk(a) - dk(b) })
                else if (F.sort === "title") list.sort(function (a, b) { return a.title.localeCompare(b.title) })
                else list.sort(function (a, b) { return dk(b) - dk(a) })
            }
            function sortSelect() {
                return "<select data-f=\"sort\"><option value=\"new\"" + (F.sort === "new" ? " selected" : "") + ">Newest</option><option value=\"old\"" + (F.sort === "old" ? " selected" : "") + ">Oldest</option><option value=\"score\"" + (F.sort === "score" ? " selected" : "") + ">Highest score</option><option value=\"title\"" + (F.sort === "title" ? " selected" : "") + ">Title</option></select>"
            }
            function cardHtml(m, extra) {
                var p = ST[m.status]
                return "<div class=\"c\"><div class=\"cv\" data-a=\"open\" data-id=\"" + m.id + "\"><img src=\"" + esc(m.cover) + "\" alt=\"\">" + (p ? "<span class=\"pl " + p[1] + "\">" + p[0] + "</span>" : "") + (m.score ? "<span class=\"scr\">" + m.score + "%</span>" : "") + (m.my ? "<span class=\"mine\">" + (MY[m.my] || m.my) + (m.myScore ? " " + (m.myScore / 10).toFixed(1) : "") + "</span>" : "") + "</div>"
                    + "<div class=\"t\" data-a=\"open\" data-id=\"" + m.id + "\">" + esc(m.title) + "</div><div class=\"m\">" + esc([m.year || "", m.format].filter(Boolean).join(" | ")) + "</div>" + (extra || "") + "</div>"
            }

            // ---- staff page
            function staffView() {
                if (!ST2 || ST2.id !== view) { $("out").innerHTML = "<div class=\"back\" data-a=\"back\">&larr; Back</div><div class=\"note\">Loading...</div>"; return }
                var list = ST2.items.filter(function (m) {
                    if (F.studio && !m.studios.some(function (x) { return String(x.id) === F.studio })) return false
                    if (F.my === "watched" && !(m.my === "COMPLETED" || m.my === "REPEATING")) return false
                    if (F.my === "onlist" && !m.my) return false
                    if (F.my === "notlisted" && m.my) return false
                    return true
                })
                sortList(list)
                var head = "<div class=\"back\" data-a=\"back\">&larr; Back</div><div class=\"shead\"><h2><span class=\"lnk\" data-a=\"web\" data-k=\"staff\" data-id=\"" + ST2.id + "\" title=\"Open on AniList\">" + esc(ST2.name || "Staff") + "</span></h2>"
                    + "<button data-a=\"" + (ST2.following ? "unfollow" : "follow") + "\" data-k=\"staff\" data-id=\"" + ST2.id + "\" data-n=\"" + esc(ST2.name) + "\">" + (ST2.following ? "Unfollow" : "Follow") + "</button></div>"
                    + "<div class=\"facts\"><span>" + ST2.items.length + " anime</span><span>" + ST2.studios.length + " studios</span><span>You watched " + ST2.watched + "</span>" + (ST2.loading ? "<span class=\"dim\">Loading more...</span>" : "") + "</div>"
                var chips = ST2.studios.length ? "<h3>Studios they worked with</h3><div class=\"chips\">" + ST2.studios.map(function (x) { return "<span class=\"chip\" data-a=\"studio\" data-id=\"" + x.id + "\" data-n=\"" + esc(x.name) + "\">" + esc(x.name) + " <b>" + x.count + "</b></span>" }).join("") + "</div>" : ""
                var bar = "<div class=\"bar2\"><select data-f=\"studio\"><option value=\"\">All studios</option>" + ST2.studios.map(function (x) { return "<option value=\"" + x.id + "\"" + (F.studio === String(x.id) ? " selected" : "") + ">" + esc(x.name) + "</option>" }).join("") + "</select>"
                    + "<select data-f=\"my\"><option value=\"\">My list: any</option><option value=\"watched\"" + (F.my === "watched" ? " selected" : "") + ">Watched</option><option value=\"onlist\"" + (F.my === "onlist" ? " selected" : "") + ">On my list</option><option value=\"notlisted\"" + (F.my === "notlisted" ? " selected" : "") + ">Not on my list</option></select>"
                    + sortSelect() + "</div>"
                var cards = list.map(function (m) {
                    return cardHtml(m, (m.roles.length ? "<div class=\"m\">" + esc(m.roles.join(", ")) + "</div>" : "") + (m.studios.length ? "<div class=\"m\">" + esc(m.studios.map(function (x) { return x.name }).join(", ")) + "</div>" : ""))
                }).join("")
                $("out").innerHTML = head + chips + bar + (list.length ? "<div class=\"cgrid\">" + cards + "</div>" : "<div class=\"note\">" + (ST2.loading ? "Loading..." : "No anime match these filters.") + "</div>")
                if (ST2.error) $("out").insertAdjacentHTML("afterbegin", "<div class=\"note err\">" + esc(ST2.error) + "</div>")
            }

            // ---- studio page
            function studioView() {
                if (!S || S.id !== view) { $("out").innerHTML = "<div class=\"note\">Loading the studio...</div>"; return }
                var items = S.items
                var genres = {}, years = {}, seasons = {}, formats = {}, statuses = {}
                items.forEach(function (m) {
                    m.genres.forEach(function (g) { genres[g] = 1 })
                    if (m.year) years[m.year] = 1
                    if (m.season) seasons[m.season] = 1
                    if (m.format) formats[m.format] = 1
                    if (m.status) statuses[m.status] = 1
                })
                var keys = function (o, desc) { var k = Object.keys(o); k.sort(); if (desc) k.reverse(); return k }
                var list = items.filter(function (m) {
                    if (F.genre && m.genres.indexOf(F.genre) < 0) return false
                    if (F.year && String(m.year) !== F.year) return false
                    if (F.season && m.season !== F.season) return false
                    if (F.format && m.format !== F.format) return false
                    if (F.status && m.status !== F.status) return false
                    if (F.my === "watched" && !(m.my === "COMPLETED" || m.my === "REPEATING")) return false
                    if (F.my === "onlist" && !m.my) return false
                    if (F.my === "notlisted" && m.my) return false
                    return true
                })
                sortList(list)
                var head = "<div class=\"back\" data-a=\"back\">&larr; Back</div><div class=\"shead\"><h2><span class=\"lnk\" data-a=\"web\" data-id=\"" + S.id + "\" title=\"Open on AniList\">" + esc(S.name || "Studio") + "</span></h2>"
                    + "<button data-a=\"" + (S.following ? "unfollow" : "follow") + "\" data-k=\"studio\" data-id=\"" + S.id + "\" data-n=\"" + esc(S.name) + "\">" + (S.following ? "Unfollow" : "Follow this studio") + "</button></div>"
                    + "<div class=\"facts\"><span>" + (S.total || items.length) + " shows</span>" + (S.avg ? "<span>Avg score " + S.avg + "%</span>" : "") + "<span>You watched " + S.watched + "</span>" + (S.myAvg ? "<span>Your avg " + S.myAvg + "/10</span>" : "") + (S.loading ? "<span class=\"dim\">Loading more...</span>" : "")
                    + (S.extraLoading ? "<span class=\"dim\">Loading missing anime...</span>" : S.canMore ? "<button data-a=\"missing\">Load missing anime</button>" : S.extra ? "<span class=\"dim\">" + (S.added ? S.added + " missing anime added" : "Nothing was missing") + "</span>" : "") + "</div>"
                var bar = "<div class=\"bar2\">"
                    + "<select data-f=\"genre\">" + options(keys(genres), F.genre, "All genres") + "</select>"
                    + "<select data-f=\"year\">" + options(keys(years, true), F.year, "All years") + "</select>"
                    + "<select data-f=\"season\">" + options(keys(seasons), F.season, "All seasons") + "</select>"
                    + "<select data-f=\"format\">" + options(keys(formats), F.format, "All formats") + "</select>"
                    + "<select data-f=\"status\">" + options(keys(statuses), F.status, "All status") + "</select>"
                    + "<select data-f=\"my\"><option value=\"\">My list: any</option><option value=\"watched\"" + (F.my === "watched" ? " selected" : "") + ">Watched</option><option value=\"onlist\"" + (F.my === "onlist" ? " selected" : "") + ">On my list</option><option value=\"notlisted\"" + (F.my === "notlisted" ? " selected" : "") + ">Not on my list</option></select>"
                    + sortSelect() + "</div>"
                var cards = list.map(function (m) { return cardHtml(m) }).join("")
                // keep the filter boxes while the cards change
                var keep = $("out").querySelector(".bar2") ? document.activeElement : null
                $("out").innerHTML = head + bar + (list.length ? "<div class=\"cgrid\">" + cards + "</div>" : "<div class=\"note\">" + (S.loading ? "Loading..." : "No anime match these filters.") + "</div>")
                if (S.error) $("out").insertAdjacentHTML("afterbegin", "<div class=\"note err\">" + esc(S.error) + "</div>")
            }

            // ---- studios tab
            function studiosView() {
                var browse = !searchQ && D.browseAll
                var results = searchQ ? (SR && SR.q === searchQ ? SR.results : null) : browse ? (BR ? BR.items : []) : D.mine
                var mineById = {}
                D.mine.forEach(function (s) { mineById[s.id] = s })
                var h = "<div class=\"bar2\"><input id=\"q\" type=\"search\" placeholder=\"Search studios on AniList...\" value=\"" + esc(searchQ) + "\">"
                    + "<select id=\"sortk\"><option value=\"watched\">Sort: shows I watched</option><option value=\"myAvg\">Sort: my average score</option><option value=\"name\">Sort: name</option><option value=\"total\">Sort: shows released</option><option value=\"avg\">Sort: highest average score</option></select>"
                    + "<label><input type=\"checkbox\" id=\"onlyf\"" + (onlyFollowed ? " checked" : "") + "> Following only</label>"
                    + "<label><input type=\"checkbox\" id=\"browseall\"" + (D.browseAll ? " checked" : "") + "> Browse all AniList studios</label></div>"
                if (!searchQ && !browse && !D.mine.length) h += "<div class=\"note\">" + (D.loading ? "Reading the studios of your list..." : "Your list has no studios yet. Search for one above.") + "</div>"
                if (searchQ && results === null) h += "<div class=\"note\">" + (SR && SR.error ? "Search failed: " + esc(SR.error) : "Searching...") + "</div>"
                var list = (results || []).map(function (s) {
                    var m = mineById[s.id] || {}
                    return { id: s.id, name: s.name, total: s.total || m.total || 0, avg: s.avg || m.avg || 0, listed: m.listed || 0, watched: m.watched || 0, myAvg: m.myAvg || 0, hasStats: s.total !== undefined ? true : m.hasStats }
                })
                if (onlyFollowed) list = list.filter(function (s) { return isFollowing(s.id) })
                list.sort(function (a, b) {
                    if (sortKey === "name") return a.name.localeCompare(b.name)
                    if (sortKey === "total") return b.total - a.total
                    if (sortKey === "avg") return b.avg - a.avg
                    if (sortKey === "myAvg") return b.myAvg - a.myAvg
                    return b.watched - a.watched || b.listed - a.listed
                })
                if (results !== null && !list.length && (searchQ || D.mine.length)) h += "<div class=\"note\">No studios found.</div>"
                h += "<div class=\"sgrid\">" + list.map(studioCardHtml).join("") + "</div>"
                if (browse) {
                    if (BR && BR.error) h += "<div class=\"note err\">" + esc(BR.error) + "</div>"
                    if (!BR || BR.loading) h += "<div class=\"note\">Loading studios...</div>"
                    else if (BR.more) h += "<div class=\"note\"><button data-a=\"browsemore\">Load more studios</button></div>"
                }
                var active = document.activeElement && document.activeElement.id
                var pos = active === "q" ? document.activeElement.selectionStart : 0
                $("out").innerHTML = h
                $("sortk").value = sortKey
                if (active === "q") { var q = $("q"); q.focus(); q.setSelectionRange(pos, pos) }
            }

            function draw() {
                if (!D) return
                $("t1").textContent = "New & upcoming (" + D.items.length + ")"
                $("t2").textContent = "Suggestions (" + (D.suggestStudios.length + D.suggestStaff.length) + ")"
                $("t3").textContent = "Studios"
                $("t4").textContent = "Following (" + (D.followed.studios.length + D.followed.staff.length) + ")"
                ;["t1", "t2", "t3", "t4"].forEach(function (id) { var e = $(id); e.className = "tab" + (e.dataset.tab === tab ? " on" : "") })
                $("onlistBox").style.display = tab === "feed" ? "inline" : "none"
                $("onlist").checked = D.showOnList
                if (document.activeElement !== $("pace")) $("pace").value = D.pace
                statusLine()
                var o = $("out")
                var f = D.followed
                if (tab === "studios") {
                    // an open studio / staff page is only redrawn when its own data changes (not for every background update)
                    if (view) { if (!$("out").querySelector(".shead")) { if (vk === "staff") staffView(); else studioView() } }
                    else studiosView()
                    return
                }
                if (tab === "feed") {
                    if (!D.items.length) { o.innerHTML = "<div class=\"note\">" + ((f.studios.length + f.staff.length) ? "Nothing new or upcoming from the people you follow" + (D.hiddenOnList ? " (that is not already on your list)" : "") + "." : "You are not following anyone yet. Open Suggestions or Studios to follow some.") + "</div>"; return }
                    o.innerHTML = "<div class=\"grid\">" + D.items.map(itemHtml).join("") + "</div>"
                }
                else if (tab === "sug") {
                    var h = ""
                    if (!D.topCount) h = "<div class=\"note\">Rate some anime on your list first, suggestions come from your highest rated.</div>"
                    else {
                        h += "<h2>Studios</h2><div class=\"rows\">" + (D.suggestStudios.length ? D.suggestStudios.map(function (x) { return rowHtml("studio", x, true) }).join("") : "<div class=\"note\">" + (D.loading ? "Loading..." : "No suggestions.") + "</div>") + "</div>"
                        h += "<h2>Directors, original creators and series composers</h2><div class=\"rows\">" + (D.suggestStaff.length ? D.suggestStaff.map(function (x) { return rowHtml("staff", x, true) }).join("") : "<div class=\"note\">" + (D.loading ? "Loading..." : "No suggestions.") + "</div>") + "</div>"
                    }
                    o.innerHTML = h
                }
                else {
                    var h2 = "<h2>Studios</h2><div class=\"rows\">" + (f.studios.length ? f.studios.map(function (x) { return rowHtml("studio", x, false) }).join("") : "<div class=\"note\">None yet.</div>") + "</div>"
                    h2 += "<h2>Staff</h2><div class=\"rows\">" + (f.staff.length ? f.staff.map(function (x) { return rowHtml("staff", x, false) }).join("") : "<div class=\"note\">None yet.</div>") + "</div>"
                    o.innerHTML = h2
                }
            }

            window.webview.on("sf:data", function (d) { D = d; draw() })
            var lastSig = { studio: "", staff: "" }
            function sigOf(s) { var c = {}; for (var k in s) if (k !== "seq") c[k] = s[k]; return JSON.stringify(c) }
            window.webview.on("sf:studio", function (s) { var g = sigOf(s); S = s; if (g === lastSig.studio) return; lastSig.studio = g; if (tab === "studios" && view && vk === "studio") studioView() })
            window.webview.on("sf:staff", function (s) { var g = sigOf(s); ST2 = s; if (g === lastSig.staff) return; lastSig.staff = g; if (tab === "studios" && view && vk === "staff") staffView() })
            window.webview.on("sf:search", function (s) { SR = s; if (tab === "studios" && !view && searchQ) studiosView() })
            window.webview.on("sf:browse", function (s) { BR = s; if (tab === "studios" && !view && !searchQ) studiosView() })

            var searchTimer = null
            document.addEventListener("input", function (e) {
                if (e.target.id === "q") {
                    searchQ = e.target.value.trim()
                    clearTimeout(searchTimer)
                    if (!searchQ) { draw(); return }
                    searchTimer = setTimeout(function () { window.webview.send("sf:search", { q: searchQ }); draw() }, 450)
                }
            })
            document.addEventListener("change", function (e) {
                var t = e.target
                if (t.id === "onlist") { window.webview.send("sf:onlist", { v: t.checked }); return }
                if (t.id === "pace") { window.webview.send("sf:pace", { v: t.value }); return }
                if (t.id === "sortk") { sortKey = t.value; draw(); return }
                if (t.id === "onlyf") { onlyFollowed = t.checked; draw(); return }
                if (t.id === "browseall") { window.webview.send("sf:browseall", { v: t.checked }); return }
                if (t.dataset && t.dataset.f) { F[t.dataset.f] = t.value; if (vk === "staff") staffView(); else studioView() }
            })
            document.addEventListener("click", function (e) {
                var t = e.target.closest("[data-tab],[data-a],#reload")
                if (!t) return
                if (t.dataset.tab) { tab = t.dataset.tab; view = 0; draw(); if (tab === "studios") window.webview.send("sf:studios", {}); return }
                if (t.id === "reload") { window.webview.send("sf:reload", {}); return }
                var a = t.dataset.a
                if (a === "back") { view = 0; S = null; ST2 = null; tab = backTab; draw(); if (tab === "studios") window.webview.send("sf:studios", {}); return }
                if (a === "browsemore") { window.webview.send("sf:browse", {}); return }
                if (a === "missing") { window.webview.send("sf:missing", { id: view }); return }
                if (a === "web") { window.webview.send("sf:web", { id: Number(t.dataset.id), k: t.dataset.k || "studio" }); return }
                if (a === "staff") {
                    if (!view) backTab = tab
                    tab = "studios"; vk = "staff"; view = Number(t.dataset.id); ST2 = null
                    F = { genre: "", year: "", season: "", format: "", status: "", sort: "new", my: "", studio: "" }
                    window.webview.send("sf:openstaff", { id: view, n: t.dataset.n || "" })
                    $("out").innerHTML = ""; lastSig = { studio: "", staff: "" }; draw()
                    return
                }
                if (a === "studio") {
                    // the follow button sits inside the card: it must not open the studio
                    if (!view) backTab = tab
                    tab = "studios"; vk = "studio"
                    view = Number(t.dataset.id)
                    S = null
                    F = { genre: "", year: "", season: "", format: "", status: "", sort: "new", my: "", studio: "" }
                    window.webview.send("sf:openstudio", { id: view, n: t.dataset.n || "" })
                    $("out").innerHTML = ""; lastSig = { studio: "", staff: "" }; draw()
                    return
                }
                window.webview.send("sf:act", { a: a, k: t.dataset.k || "", id: Number(t.dataset.id), n: t.dataset.n || "" })
            })
            window.webview.send("sf:ready", {})
        }

        function html() {
            return "<!doctype html><html><head><meta charset=\"utf-8\"><style>"
                + ":root{color-scheme:dark}html{overflow:hidden}*{box-sizing:border-box}body{margin:0;padding:1.25rem 1.5rem 3rem;background:transparent;color:#e4e4e7;font:14px/1.4 Inter,system-ui,sans-serif}"
                + "h1{font-size:1.6rem;margin:0 0 .25rem}h2{font-size:1.05rem;margin:1.4rem 0 .6rem}.sub{color:#a1a1aa;margin-bottom:1rem}"
                + ".tabs{display:flex;gap:.5rem;margin:1rem 0;flex-wrap:wrap;align-items:center}.tab{padding:.45rem .9rem;border-radius:.6rem;background:rgba(255,255,255,.06);cursor:pointer;border:1px solid rgba(255,255,255,.08)}.tab.on{background:#6152df;border-color:#6152df;color:#fff}"
                + ".sp{flex:1}button,label,select,input{font:inherit;color:#fff}button,select,input[type=search]{background:#18181b;border:1px solid rgba(255,255,255,.18);border-radius:.5rem;padding:.35rem .7rem}button,select{cursor:pointer}button:hover{background:#27272a}select option{background:#000;color:#fff}input[type=search]{min-width:15rem}"
                + ".grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(25rem,1fr));gap:1rem}"
                + ".it{display:flex;gap:.9rem;padding:.7rem;border-radius:.8rem;background:rgba(255,255,255,.04);border:1px solid rgba(255,255,255,.07)}"
                + ".it img{width:5.2rem;height:7.4rem;object-fit:cover;border-radius:.5rem;flex:none;background:#161616;cursor:pointer}.bd{display:flex;flex-direction:column;gap:.25rem;min-width:0;flex:1}"
                + ".ti{font-weight:600;color:#fff;cursor:pointer;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}.ti:hover{text-decoration:underline}.meta{color:#a1a1aa;font-size:.8rem}"
                + ".pill{display:inline-block;padding:.1rem .5rem;border-radius:9999px;font-size:.72rem;font-weight:700;background:rgba(97,82,223,.3);color:#c4b9ff;margin-right:.3rem}.pill.g{background:rgba(34,197,94,.25);color:#86efac}.pill.o{background:rgba(245,158,11,.25);color:#fcd34d}"
                + ".rows{display:flex;flex-direction:column;gap:.5rem;max-width:46rem}.row{display:flex;align-items:center;gap:.8rem;padding:.6rem .8rem;border-radius:.7rem;background:rgba(255,255,255,.04);border:1px solid rgba(255,255,255,.07)}.row .nm{font-weight:600;color:#fff}.row .why{color:#a1a1aa;font-size:.8rem}.row .l{flex:1;min-width:0}.lnk{cursor:pointer}.lnk:hover{text-decoration:underline}"
                + ".note{padding:1.5rem 0;color:#a1a1aa}.err{color:#fca5a5}.dim{color:#71717a}.bar{height:.3rem;background:rgba(255,255,255,.1);border-radius:9999px;overflow:hidden;margin:.5rem 0;max-width:20rem}.bar i{display:block;height:100%;background:#6152df}"
                + ".bar2{display:flex;gap:.5rem;flex-wrap:wrap;align-items:center;margin:.2rem 0 1rem}"
                + ".sgrid{display:grid;grid-template-columns:repeat(auto-fill,minmax(17rem,1fr));gap:.8rem}"
                + ".sc2{position:relative;padding:.85rem .9rem;border-radius:.8rem;background:rgba(255,255,255,.04);border:1px solid rgba(255,255,255,.07);cursor:pointer;min-height:5.6rem}.sc2:hover{background:rgba(255,255,255,.08)}"
                + ".sn{font-weight:700;color:#fff;margin-bottom:.3rem;padding-right:5rem}.st{display:flex;gap:.8rem;color:#a1a1aa;font-size:.8rem;flex-wrap:wrap}.st.me{color:#c4b9ff;margin-top:.15rem}"
                + ".fbtn{position:absolute;right:.6rem;top:.6rem;display:none;font-size:.78rem;padding:.2rem .6rem}.sc2:hover .fbtn{display:block}"
                + ".chips{display:flex;flex-wrap:wrap;gap:.4rem;margin:.4rem 0 1rem}.chip{padding:.25rem .65rem;border-radius:999px;background:rgba(255,255,255,.06);border:1px solid rgba(255,255,255,.1);cursor:pointer}.chip:hover{background:rgba(255,255,255,.12)}.chip b{color:#a1a1aa;font-weight:600;margin-left:.2rem}h3{font-size:1rem;margin:.6rem 0 .2rem}"
                + ".back{display:inline-block;margin:.2rem 0 .8rem;color:#a1a1aa;cursor:pointer}.back:hover{color:#fff}.shead{display:flex;align-items:center;gap:1rem;flex-wrap:wrap}.shead h2{margin:0;font-size:1.4rem}"
                + ".facts{display:flex;gap:1rem;flex-wrap:wrap;color:#a1a1aa;margin:.5rem 0 1rem}"
                + ".cgrid{display:grid;grid-template-columns:repeat(auto-fill,minmax(10.5rem,1fr));gap:1rem}.c{position:relative}.cv{position:relative;aspect-ratio:6/8;border-radius:.6rem;overflow:hidden;background:#161616;cursor:pointer}.cv img{width:100%;height:100%;object-fit:cover}"
                + ".pl{position:absolute;left:.4rem;top:.4rem;font-size:.68rem;font-weight:700;padding:.12rem .4rem;border-radius:.4rem;background:rgba(97,82,223,.92);color:#fff}.pl.g{background:rgba(22,163,74,.92)}.pl.o{background:rgba(217,119,6,.95)}"
                + ".scr{position:absolute;right:.4rem;top:.4rem;font-size:.7rem;font-weight:700;padding:.1rem .4rem;border-radius:.4rem;background:rgba(0,0,0,.7)}.mine{position:absolute;left:0;right:0;bottom:0;padding:.25rem .4rem;font-size:.7rem;font-weight:700;background:rgba(97,82,223,.92);color:#fff;text-align:center}"
                + ".t{margin-top:.45rem;font-weight:600;color:#fff;line-height:1.25;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;cursor:pointer}.m{color:#a1a1aa;font-size:.75rem}"
                + "</style></head><body><h1>Studio Follow</h1><div class=\"sub\">Follow studios and staff, and browse everything a studio made.</div>"
                + "<div class=\"tabs\"><div class=\"tab on\" data-tab=\"feed\" id=\"t1\"></div><div class=\"tab\" data-tab=\"sug\" id=\"t2\"></div><div class=\"tab\" data-tab=\"studios\" id=\"t3\"></div><div class=\"tab\" data-tab=\"fol\" id=\"t4\"></div><span class=\"sp\"></span><label id=\"onlistBox\"><input type=\"checkbox\" id=\"onlist\"> Show anime already on my list</label>Pace <select id=\"pace\"><option value=\"slow\">Slow (one request every 20-40 s)</option><option value=\"normal\">Normal (8-15 s)</option><option value=\"fast\">Fast (3-6 s)</option></select> <button id=\"reload\">Refresh</button></div>"
                + "<div id=\"status\"></div><div id=\"out\"><div class=\"note\">Loading...</div></div>"
                + "<script>(" + String(sfClient) + ")()</script></body></html>"
        }
        wv.setContent(() => html())

        // ---------------------------------------------------------------- events from the page
        // Everything runs by itself in the background, slowly, and only for what is missing or old
        const loadedAt = Date.now()
        function planAll() {
            if (Date.now() - loadedAt < START_DELAY) return
            planJobs(false)
            planStudiosTab()
        }
        ctx.setTimeout(planAll, START_DELAY + 500)
        ctx.setInterval(planAll, 6 * 3600 * 1000)

        wv.channel.on("sf:ready", () => {
            planAll()
            publish()
        })
        // Browse every studio of AniList, most favourited first, one page at a time
        function loadBrowse() {
            if (!browseMore || browseState.get().loading) return
            if (Date.now() < pausedUntil) {
                browseState.set({ items: browseItems, more: browseMore, loading: false, error: "AniList rate limit: wait a few minutes" })
                return
            }
            browseState.set({ items: browseItems, more: browseMore, loading: true, error: "" })
            ctx.setTimeout(() => {
                try {
                    const page = browsePage + 1
                    const data = gql("query($p:Int){Page(page:$p,perPage:24){pageInfo{hasNextPage} studios(sort:FAVOURITES_DESC){" + STAT_FIELDS + "}}}", { p: page })
                    const list = (data && data.Page && data.Page.studios) || []
                    const have = {}
                    browseItems.forEach((s) => { have[s.id] = 1 })
                    list.filter(Boolean).forEach((s) => {
                        if (have[Number(s.id)]) return
                        browseItems.push(Object.assign({ id: Number(s.id), name: String(s.name) }, statOf(s)))
                    })
                    browsePage = page
                    browseMore = !!(data && data.Page && data.Page.pageInfo && data.Page.pageInfo.hasNextPage)
                    browseState.set({ items: browseItems, more: browseMore, loading: false, error: "" })
                }
                catch (e) {
                    if (isRateLimit(e)) { pauseLen = Math.min(pauseLen ? pauseLen * 2 : RATE_PAUSE, 20 * 60 * 1000); pausedUntil = Date.now() + pauseLen }
                    browseState.set({ items: browseItems, more: browseMore, loading: false, error: msg(e) })
                }
            }, 20)
        }
        wv.channel.on("sf:studios", () => {
            planAll()
            if (prefs.browseAll && !browseItems.length) loadBrowse()
        })
        wv.channel.on("sf:browse", () => loadBrowse())
        wv.channel.on("sf:browseall", (p) => {
            prefs.browseAll = !!(p && p.v)
            savePrefs()
            publish()
            if (prefs.browseAll && !browseItems.length) loadBrowse()
        })
        wv.channel.on("sf:missing", (p) => {
            if (p && p.id && studioPages[Number(p.id)] && !studioPages[Number(p.id)].extraLoading) {
                studioPages[Number(p.id)].error = ""
                loadMissing(Number(p.id), 1)
                publishStudio(Number(p.id))
            }
        })
        // The page runs in a sandbox that cannot open links: the plugin opens the AniList page for it
        wv.channel.on("sf:web", async (p) => {
            const id = Number(p && p.id)
            if (!id) return
            const url = "https://anilist.co/" + (p.k === "staff" ? "staff" : "studio") + "/" + id
            try {
                const script = await ctx.dom.createElement("script")
                script.setProperty("text", "window.open(" + JSON.stringify(url) + ",\"_blank\");document.currentScript&&document.currentScript.remove()")
            }
            catch (e) {
                ctx.toast.info("Open " + url)
            }
        })
        wv.channel.on("sf:reload", () => {
            Object.keys(failedAt).forEach((k) => delete failedAt[k])
            planJobs(true) // only the listing (what your followed studios and staff released) is asked again
            planStudiosTab() // plus anything new on your list
        })
        wv.channel.on("sf:onlist", (p) => {
            prefs.showOnList = !!(p && p.v)
            savePrefs()
            publish()
        })
        wv.channel.on("sf:pace", (p) => {
            if (p && PACES[p.v]) {
                prefs.pace = p.v
                savePrefs()
                queue.forEach((j) => { j.gap = 0 })
                publish()
            }
        })
        let searchSeq = 0
        wv.channel.on("sf:search", (p) => {
            const q = String((p && p.q) || "").trim()
            if (!q) return
            const mySeq = ++searchSeq
            if (Date.now() < pausedUntil) {
                searchState.set({ q: q, results: [], loading: false, error: "AniList rate limit: wait a few minutes" })
                return
            }
            searchState.set({ q: "", results: [], loading: true, error: "" })
            ctx.setTimeout(() => {
                try {
                    const results = searchStudios(q)
                    if (mySeq === searchSeq) searchState.set({ q: q, results: results, loading: false, error: "" })
                }
                catch (e) {
                    if (mySeq === searchSeq) searchState.set({ q: q, results: [], loading: false, error: msg(e) })
                }
            }, 20)
        })
        wv.channel.on("sf:openstaff", (p) => {
            if (p && p.id) openStaff(Number(p.id), String(p.n || ""))
        })
        wv.channel.on("sf:openstudio", (p) => {
            if (p && p.id) openStudio(Number(p.id), String(p.n || ""))
        })
        wv.channel.on("sf:act", (p) => {
            if (!p || !p.id) return
            const id = Number(p.id)
            if (p.a === "open") {
                ctx.screen.navigateTo("/entry", { id: String(id) })
                return
            }
            const bag = p.k === "studio" ? follows.studios : p.k === "staff" ? follows.staff : null
            if (!bag) return
            if (p.a === "follow") {
                bag[id] = String(p.n || id)
                saveFollows()
                planJobs(false)
            }
            else if (p.a === "unfollow") {
                delete bag[id]
                saveFollows()
            }
            publish()
            if (p.k === "studio" && studioPages[id]) publishStudio(id)
            if (p.k === "staff" && staffPages[id]) publishStaff(id)
        })
    })
}
