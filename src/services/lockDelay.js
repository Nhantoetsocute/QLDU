// Seconds locked after the Nth failed login (N >= 4): 30, 30, 60, 90, 150 ... capped at one hour.
// Display only; the server (backend/src/services/loginService.js) enforces the real lock.
export function lockSeconds(attempts) {
  let previous = 0;
  let current = 1;
  for (let n = attempts - 3; n > 1 && current * 30 < 3600; n--) {
    [previous, current] = [current, previous + current];
  }
  return Math.min(3600, current * 30);
}
