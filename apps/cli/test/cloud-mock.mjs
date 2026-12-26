// Preloaded into the CLI by cli.test.ts: answers DigitalOcean's API with two servers and an
// agent VM. Anything else fails, so no test can reach a real cloud.
const droplet = (id, name, tags) => ({
  id, name, tags, status: "active", created_at: "2026-01-01T00:00:00Z", memory: 2048, vcpus: 1, disk: 50,
  region: { slug: "nyc3" }, size: { slug: "s-1vcpu-2gb", price_hourly: 0.01, price_monthly: 12 },
  image: { distribution: "Ubuntu", name: "24.04" }, networks: { v4: [{ type: "public", ip_address: `10.1.0.${id}` }] },
});
const droplets = [
  droplet(1, "web1", ["convoy", "convoy-kind:server", "convoy-ssh-user:ops"]),
  droplet(2, "untagged1", ["convoy", "convoy-kind:server"]),
  droplet(3, "vm1", ["convoy"]),
];
globalThis.fetch = async (url, init) => {
  const { pathname, hostname } = new URL(url);
  if (hostname !== "api.digitalocean.com" || (init?.method ?? "GET") !== "GET") throw new Error(`unexpected request: ${init?.method} ${url}`);
  return Response.json(pathname === "/v2/droplets" ? { droplets } : { images: [], snapshots: [] });
};
