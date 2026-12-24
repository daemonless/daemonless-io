---
title: "Netavark on FreeBSD: Podman Networking, Migration, and VLANs"
description: "Set up Netavark and aardvark-dns for Podman on FreeBSD: migrate from CNI with netavark-migrate, configure pf anchors, unmanaged LAN bridges, DHCP, and 802.1Q VLANs."
---

# Netavark for Podman on FreeBSD

**Netavark** is Podman's modern Rust network stack, paired with **aardvark-dns** for container name resolution. On FreeBSD it replaces the legacy CNI plugin chain (`cni-plugins`, `cni-dnsname`, `cni-epair`) with a single native backend built on `if_bridge(4)`, `epair(4)`, `pf(4)` via `libpfctl`, and a native BPF DHCP proxy.

- **Podman 5 (`sysutils/podman`):** CNI remains the default; Netavark is opt-in.
- **Podman 6:** Removes CNI entirely (`network_backend = "cni"` is rejected) and uses Netavark exclusively.

## CNI vs. Netavark at a Glance

| Capability | Legacy CNI | Netavark |
|------------|-----------|----------|
| **Container DNS** | Separate `cni-dnsname` + `dnsmasq` | Automatic (`aardvark-dns`) |
| **`pf` rule lifecycle** | `<cni-nat>` emptied by `service pf restart` | Sub-anchors under `netavark/*` survive `service pf reload` and `restart` |
| **Network isolation** | Manual `pf` rules | Strict by default; `-o isolate=false`, `isolate=true`, `--internal` |
| **Direct LAN / VLAN bridges** | Separate `cni-epair` `.conflist` files | Native `podman network create -o mode=unmanaged` + `-o vlan=<vid>` |
| **LAN DHCP leases** | Host `dhclient` per container | Native BPF `netavark dhcp-proxy` (T1/T2 renewals, release on stop) |
| **Podman 6 compatibility** | Removed | Required |

## Installation

Install `netavark` from FreeBSD packages (`latest` branch once built):

```bash
pkg install netavark
```

Installing the package pulls in `aardvark-dns` and `libpfctl`, and does **not** alter an active Podman 5 CNI host until you opt in.

## Quick Setup & CNI Migration (`netavark-migrate`)

The `net/netavark` port ships `/usr/local/sbin/netavark-migrate` to check readiness, configure the host side, migrate an existing CNI host in place, or roll back to CNI.

### 1. Preflight Check (Read-Only)

Inspect your host, `pf.conf`, CNI networks, and containers without changing anything:

```bash
netavark-migrate check
```

### 2. Prepare the Host Only

Configure `/etc/pf.conf` anchors (creating `/etc/pf.conf` if missing), enable `pf` (`pf_enable="YES"`), set `/boot/loader.conf` (`pf_load="YES"`), `net.pf.filter_local=1`, and `dns_bind_port` (when a host resolver already binds port 53, restarting `podman_service` if running on the matching backend) without changing Podman's active backend or restarting containers:

```bash
netavark-migrate host
```

### 3. Migrate CNI to Netavark

Stop running containers, convert CNI networks, switch `network_backend = "netavark"`, enable IP forwarding (`gateway_enable="YES"`), restart `podman_service` if running, and bring containers back up (add `--no-start` to leave containers stopped after migration):

```bash
netavark-migrate
```

`netavark-migrate` requires `/etc/pf.conf` to exist and `pf` to already be enabled (run `netavark-migrate host` first if `pf` is not yet set up).

### Rolling Back to CNI

On Podman 5, revert to CNI and restore saved CNI conflists, containers, and backend configuration with:

```bash
netavark-migrate back
```

`netavark-migrate back` refuses to run on Podman 6+, which removed CNI support.

## Manual Host Configuration

If you are setting up a fresh host or prefer managing config files directly, complete the four steps below.

### 1. Select the Netavark Backend

Create `/usr/local/etc/containers/containers.conf.d/50-netavark.conf`:

```toml
[network]
network_backend = "netavark"
```

If `podman_service` is running, restart it after updating `containers.conf.d` (`service podman_service restart`).

### 2. Add `pf` Anchors to `/etc/pf.conf`

Netavark keeps all NAT, port-forwarding, and isolation rules inside `netavark/*` sub-anchors and never rewrites `/etc/pf.conf`. Place the translation anchors with your NAT/redirect rules and the filter anchor with your filter rules:

```pf
nat-anchor "netavark/*"
rdr-anchor "netavark/*"
anchor "netavark/*"
```

Older root-ruleset `table <netavark-subnets>` and `table <netavark-isolated>` lines are no longer needed (keeping them in an existing `/etc/pf.conf` is harmless).

!!! note "Default-deny `pf` rulesets"
    Netavark does not add general `pass` rules for ordinary outbound or bridge traffic. If your `/etc/pf.conf` ends with `block all`, allow your container subnets after `anchor "netavark/*"` (for example `pass from 10.88.0.0/16` and `pass to 10.88.0.0/16`). Published ports are admitted automatically via `rdr pass ... tag netavark-rdr` and a matching outbound bridge rule.

### 3. Enable Local Filtering for `127.0.0.1` and Host IPs

To reach published ports from the host itself (including `127.0.0.1:<port>`), enable `net.pf.filter_local=1` **before** `pf` loads at boot:

```bash
sysctl net.pf.filter_local=1
echo 'net.pf.filter_local=1' >> /etc/sysctl.conf
sysrc -f /boot/loader.conf pf_load="YES"
sysrc pf_enable="YES"
```

Then start `pf` on a fresh host, or restart `pf` if it is already running so both the edited `/etc/pf.conf` anchors and `net.pf.filter_local=1` take effect (existing `netavark/*` sub-anchors are preserved across `service pf restart`):

```bash
service pf start    # if pf is not yet running
service pf restart  # if pf is already running
```

!!! warning "Do not use `set skip on lo0` (or `set skip on lo`)"
    `set skip` bypasses `pf` translation (`rdr-anchor "netavark/*"`) on `lo0`, which breaks `127.0.0.1:<port>` connections to published container ports even when `net.pf.filter_local=1` is set. If your ruleset blocks by default or runs `local_unbound`, replace `set skip on lo0` with `pass quick on lo0` in your filter rules.

!!! tip "IPv6 hosts using SLAAC Router Advertisements"
    Netavark enables IP forwarding (`net.inet.ip.forwarding` and `net.inet6.ip6.forwarding`) automatically when setting up networks. If the host receives its own IPv6 address via SLAAC, also add `net.inet6.ip6.rfc6204w3=1` to `/etc/sysctl.conf` so enabling IPv6 forwarding does not cause the host to ignore Router Advertisements.

### 4. Avoid Host Port 53 Conflicts (`dns_bind_port`)

`aardvark-dns` binds port 53 on each network's gateway address. If a host resolver such as `dnsmasq` or `unbound` already listens on `*:53`, `aardvark-dns` will fail to start.

Move `aardvark-dns` to another port in `/usr/local/etc/containers/containers.conf.d/50-netavark.conf` before starting containers—Netavark's `pf` driver automatically redirects each container's port 53 traffic to it without affecting host or LAN resolvers:

```toml
[network]
network_backend = "netavark"
dns_bind_port = 5300
```

If `podman_service` is running, restart it (`service podman_service restart`) so it picks up `dns_bind_port`. `aardvark-dns` 2.1.0 also uses inotify (`vfs.inotify.max_user_instances` must be `0` or higher; the FreeBSD default is `256`).

## Creating Networks

### Private Bridge with Automatic DNS

Custom bridge networks get automatic container name resolution via `aardvark-dns`:

```bash
podman network create media
podman run -d --network media --name postgres ghcr.io/daemonless/postgres:latest
podman run -d --network media --name app -p 8080:8080 ghcr.io/daemonless/app:latest
```

### Isolated and Internal Networks

In Netavark 2.0, custom `bridge` networks default to `isolate=strict`, blocking cross-network container traffic from every other Netavark subnet without manual `pf` rules. Override this per network with `-o isolate` (`--opt isolate`) or restrict outbound access with `--internal`:

```bash
# Strict isolation (default for bridge networks; blocks all other Netavark subnets)
podman network create strict-dmz

# Isolated from other isolated networks, but reachable from isolate=false networks
podman network create --opt isolate=true dmz

# Allow cross-network traffic with other non-strict networks
podman network create --opt isolate=false shared-apps

# Internal-only (no outbound NAT or internet access; on-link peers only)
podman network create --internal db-only
```

Published ports (`-p`) on isolated networks remain reachable from the host and LAN because Netavark tags redirected traffic (`netavark-rdr`) and permits matching return state on the bridge.

## Unmanaged LAN Bridges, DHCP, and 802.1Q VLANs

On FreeBSD, a bridge network with `-o mode=unmanaged --interface-name <host_bridge>` attaches container `epair` interfaces directly to an existing host `if_bridge(4)`—FreeBSD's native counterpart to Linux `macvlan` (and replacement for `cni-epair`). Netavark does not create the bridge, assign a gateway, or add outbound NAT.

### Prepare the Host Bridge

Ensure your host bridge exists in `/etc/rc.conf` (if `em0` currently holds the host's IP or DHCP lease, move that address configuration onto `bridge0` per `if_bridge(4)`):

```bash
sysrc cloned_interfaces+="bridge0"
sysrc ifconfig_bridge0="addm em0 up"
service netif cloneup
service netif start bridge0
```

If you plan to assign per-network 802.1Q VLANs with `-o vlan=<vid>`, persist `vlanfilter` on the host bridge (configure `tagged` VLANs on the uplink `em0` per `if_bridge(4)`, and include `defuntagged <vid>` if you also attach networks without `-o vlan=`):

```bash
sysrc ifconfig_bridge0="addm em0 vlanfilter defuntagged 1 up"
ifconfig bridge0 vlanfilter defuntagged 1
```

Without `defuntagged`, a `vlanfilter`-enabled bridge rejects any unmanaged network that omits `-o vlan=`.

### Static or Pooled LAN IPs

```bash
podman network create -d bridge \
  -o mode=unmanaged \
  --interface-name bridge0 \
  --subnet 192.168.1.0/24 \
  --gateway 192.168.1.1 \
  --ip-range 192.168.1.200/29 \
  --disable-dns \
  lan-static
```

Pass `--disable-dns` when the host bridge itself has no IP address for `aardvark-dns` to bind to (if you moved the host's IP onto `bridge0` above, you can omit `--disable-dns` to keep container DNS active).

### External LAN DHCP (`netavark dhcp-proxy`)

Let your router or LAN DHCP server hand out container IPs over `/dev/bpf`:

```bash
podman network create -d bridge \
  -o mode=unmanaged \
  --interface-name bridge0 \
  --ipam-driver dhcp \
  lan-dhcp

podman run -d --network lan-dhcp --name unifi ghcr.io/daemonless/unifi:latest
```

Netavark auto-starts `netavark dhcp-proxy` on demand at `/var/run/podman/nv-proxy.sock` (logs in `/var/run/podman/nv-proxy.log`), sends a MAC-based Option 61 Client-ID, renews leases at T1/T2, and releases them when containers stop.

If you prefer persistent `rc(8)` supervision instead of on-demand startup (logs in `/var/log/netavark_dhcp_proxy.log`), enable the bundled service:

```bash
sysrc netavark_dhcp_proxy_enable="YES"
service netavark_dhcp_proxy start
```

### 802.1Q VLAN Tagging

Attach containers to a specific untagged VLAN ID (`1`–`4094`) on a `vlanfilter`-enabled host bridge:

```bash
podman network create -d bridge \
  -o mode=unmanaged \
  -o vlan=20 \
  --interface-name bridge0 \
  --ipam-driver dhcp \
  iot-vlan20
```

## Operations & Troubleshooting

### Inspecting and Reloading `pf` Rules

List active Netavark anchors:

```bash
pfctl -s Anchors -a netavark
```

Unlike CNI, `service pf reload`, `service pf restart`, and `pfctl -F all && pfctl -f /etc/pf.conf` all preserve rules, NAT rules, and `<isolated>` tables inside `netavark/*` sub-anchors. If you flush the sub-anchors directly, rebuild them for all running containers with:

```bash
/usr/local/libexec/podman/netavark firewall-reload
```

### Common Issues

- **`aardvark-dns failed to start` (`Address already in use`):** A host resolver (`dnsmasq` or `unbound`) is bound to `*:53`. Set `dns_bind_port = 5300` under `[network]` in `/usr/local/etc/containers/containers.conf.d/50-netavark.conf`, stop any running `aardvark-dns`, and restart affected containers.
- **Published ports work from other machines, but `127.0.0.1:<port>` times out on the host:** Confirm `sysctl net.pf.filter_local` is `1`, cycle `pf` (`service pf restart`, or `pfctl -d; pfctl -e -f /etc/pf.conf`), and check `/etc/pf.conf` does not contain `set skip on lo0` (replace with `pass quick on lo0`).
- **IPv6 loopback (`[::1]:<port>`) from the host:** FreeBSD's RFC 4291 loopback scope check drops return packets on `[::1]`. Connect via `127.0.0.1`, the bridge gateway IPv6 address, or a non-loopback host IPv6 address instead.
- **SCTP port mappings:** FreeBSD `pf` does not rewrite SCTP destination ports on `rdr`, so host and container SCTP port numbers must match.

For full firewall rule internals, see `man 7 netavark-pf` (`netavark-pf(7)`).
