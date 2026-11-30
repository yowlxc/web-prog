export function createRealtime({ makeSocket, refresh, onConnected, onFrame }) {
    let socket = null
    let token = null
    let timer = null
    let delay = 500

    function connect() {
        if (!token || socket) return
        const url = new URL('/ws', window.location.href)
        url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
        const current = makeSocket(url)
        socket = current
        const requestId = 'auth'
        current.onopen = () => {
            if (socket === current) current.send(JSON.stringify({ type: 'auth', requestId, payload: { accessToken: token } }))
        }
        current.onmessage = event => {
            if (socket !== current) return
            const frame = JSON.parse(event.data)
            if (frame.type === 'auth.ok' && frame.requestId === requestId) {
                delay = 500
                onConnected()
            } else {
                onFrame(frame)
            }
        }
        current.onclose = async event => {
            if (socket !== current) return
            socket = null
            if (event.code === 4403) return
            const usedToken = token
            if (event.code === 4401) {
                await refresh()
                if (socket || token !== usedToken) return
            }
            const jitter = Math.floor(Math.random() * 200)
            timer = setTimeout(connect, delay + jitter)
            delay = Math.min(delay * 2, 15_000)
        }
    }

    return {
        setToken(next) {
            if (token === next) return
            token = next
            clearTimeout(timer)
            const previous = socket
            socket = null
            previous?.close()
            delay = 500
            connect()
        }
    }
}

export function createRefreshScheduler(refresh, interval = 750) {
    let timer
    let last = 0
    return {
        request() {
            if (timer !== undefined) return
            timer = setTimeout(() => {
                timer = undefined
                last = Date.now()
                refresh()
            }, Math.max(100, interval - (Date.now() - last)))
        },
        stop() {
            clearTimeout(timer)
            timer = undefined
        }
    }
}
