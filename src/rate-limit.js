export class RateLimiter {
  constructor({ perUser = 10, perChannel = 20, perModel = 20, windowMs = 60000, now = () => Date.now() } = {}) {
    this.perUser = perUser;
    this.perChannel = perChannel;
    this.perModel = perModel;
    this.windowMs = windowMs;
    this.now = now;
    this.users = new Map();
    this.channels = new Map();
    this.model = [];
  }

  prune(t) {
    const cutoff = t - this.windowMs;
    for (const map of [this.users, this.channels]) {
      for (const [key, values] of map) {
        const kept = values.filter((ts) => ts > cutoff);
        if (kept.length) map.set(key, kept);
        else map.delete(key);
      }
    }
    this.model = this.model.filter((ts) => ts > cutoff);
  }

  take(map, key, limit, t) {
    const values = map.get(key) || [];
    if (values.length >= limit) return false;
    values.push(t);
    map.set(key, values);
    return true;
  }

  allow(userId, channelId) {
    const t = this.now();
    this.prune(t);
    return this.take(this.users, userId, this.perUser, t) &&
      this.take(this.channels, channelId, this.perChannel, t);
  }

  allowModel() {
    const t = this.now();
    this.prune(t);
    if (this.model.length >= this.perModel) return false;
    this.model.push(t);
    return true;
  }
}
