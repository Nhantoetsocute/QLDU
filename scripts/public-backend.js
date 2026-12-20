// Publishes the local backend through a Cloudflare quick tunnel: node scripts/run-node.js scripts/public-backend.js
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { parseEnv } = require('node:util');

const backend = path.join(__dirname, '../backend');

// api.trycloudflare.com shows up in cloudflared's error messages and is not a tunnel.
const findTunnelUrl = (output) => output.match(/https:\/\/(?!api\.)[a-z0-9-]+\.trycloudflare\.com/)?.[0] ?? null;

function readBackendEnv() {
    try { return parseEnv(fs.readFileSync(path.join(backend, '.env'), 'utf8')); }
    catch (error) { if (error.code === 'ENOENT') return {}; throw error; }
}

const portInUse = (port) => new Promise(resolve => {
    const socket = net.connect({ host: '127.0.0.1', port });
    socket.once('connect', () => { socket.destroy(); resolve(true); });
    socket.once('error', () => resolve(false));
});

async function main() {
    const env = { ...readBackendEnv(), ...process.env };
    const port = Number(env.PORT) || 3000;
    // Otherwise the tunnel would publish whatever already listens there, e.g. a development-mode backend.
    if (await portInUse(port)) {
        console.error(`Cổng ${port} đang được dùng. Hãy dừng backend (hoặc chương trình) đang chạy trên cổng này trước.`);
        process.exitCode = 1;
        return;
    }
    // A throwaway config keeps cloudflared away from ~/.cloudflared/config.yml, which may belong to another project.
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'qldu-tunnel-'));
    const config = path.join(directory, 'config.yml');
    fs.writeFileSync(config, 'no-autoupdate: true\n');

    const tunnel = spawn(env.CLOUDFLARED_PATH || 'cloudflared',
        ['tunnel', '--config', config, '--no-autoupdate', '--url', `http://127.0.0.1:${port}`],
        { stdio: ['ignore', 'pipe', 'pipe'] });
    let server;
    let stopping = false;
    let output = '';
    const stop = (code) => {
        if (stopping) return;
        stopping = true;
        clearTimeout(timeout);
        tunnel.kill();
        server?.kill();
        fs.rmSync(directory, { recursive: true, force: true });
        process.exitCode = code;
    };
    const timeout = setTimeout(() => {
        console.error(`Không nhận được URL từ cloudflared sau 60 giây.\n${output}`);
        stop(1);
    }, 60_000);

    const onOutput = (chunk) => {
        if (server) {
            for (const line of chunk.split('\n')) if (line.includes(' ERR ')) console.error(`cloudflared: ${line.trim()}`);
            return;
        }
        output = (output + chunk).slice(-4000);
        const url = findTunnelUrl(output);
        if (!url || stopping) return;
        clearTimeout(timeout);
        // dotenv never overrides variables that are already set, so these win over backend/.env.
        server = spawn(process.execPath, ['server.js'], {
            cwd: backend,
            stdio: 'inherit',
            env: {
                ...process.env, NODE_ENV: 'production', HOST: '127.0.0.1', PORT: String(port),
                TRUST_PROXY: 'loopback', PUBLIC_BASE_URL: url,
                // Production rejects http origins (the dev defaults in .env), so only https ones are passed on.
                CORS_ORIGINS: (env.CORS_ORIGINS || '').split(',').map(value => value.trim()).filter(value => value.startsWith('https://')).join(','),
            },
        });
        server.on('error', error => { console.error('Không chạy được backend:', error.code); stop(1); });
        server.on('exit', code => {
            if (!stopping) console.error('Backend đã dừng.');
            stop(code ?? 1);
        });
        console.log(`\nDùng cho app:\nEXPO_PUBLIC_API_BASE_URL=${url}\nKiểm tra: node scripts/check-public-security.js ${url}\n`);
    };
    for (const stream of [tunnel.stdout, tunnel.stderr]) stream.setEncoding('utf8').on('data', onOutput);
    tunnel.on('error', error => {
        console.error(error.code === 'ENOENT' ? 'Không tìm thấy cloudflared. Cài đặt hoặc đặt CLOUDFLARED_PATH.' : `Không chạy được cloudflared: ${error.code}`);
        stop(1);
    });
    tunnel.on('exit', () => {
        if (!stopping) console.error(server ? 'cloudflared đã dừng.' : `cloudflared đã dừng trước khi tạo tunnel:\n${output}`);
        stop(1);
    });
    for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => stop(0));
}

if (require.main === module) main().catch(error => {
    console.error('Không thể mở backend công khai:', error.code || error.message);
    process.exitCode = 1;
});

module.exports = { findTunnelUrl };
