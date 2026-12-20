const { isIP } = require('node:net');

// One IPv6 subscriber usually owns a whole /64, so IP limits key on that prefix.
function ipKey(ip) {
    if (isIP(ip || '') !== 6 || ip.includes('.')) return ip || 'unknown';
    const [head, tail] = ip.split('%')[0].split('::');
    const left = head ? head.split(':') : [];
    const right = tail ? tail.split(':') : [];
    const groups = tail === undefined ? left : [...left, ...Array(8 - left.length - right.length).fill('0'), ...right];
    return `${groups.slice(0, 4).map(group => parseInt(group, 16).toString(16)).join(':')}::/64`;
}

module.exports = { ipKey };
