---
title: "FreeBSD Container Networking: Bridge, Host, and VNET Modes"
description: "Configure Podman networking on FreeBSD. Learn bridge mode with pf firewall, host networking for discovery, and VNET for isolation. Includes DNS setup guide."
---

# Networking

FreeBSD Podman containers support several networking modes. Understanding which one to use is critical for connectivity and performance.

## Bridge Networking (Default)

The container gets its own IP address on a virtual network (usually `10.88.0.0/16`).

### Port Forwarding

```bash
podman run -d -p 7878:7878 --name radarr ghcr.io/daemonless/radarr:latest
```

Maps container port to host port. Requires pf configuration.

### Multiple Ports

```bash
podman run -d \
  -p 80:80 \
  -p 443:443 \
  -p 8080:8080 \
  --name traefik ghcr.io/daemonless/traefik:latest
```

### pf.conf Setup

Add to `/etc/pf.conf`:

```
# Primary network interface (replace em0 with your interface)
ext_if="em0"

# Podman container networking
rdr-anchor "cni-rdr/*"
nat-anchor "cni-rdr/*"
table <cni-nat>
nat on $ext_if inet from <cni-nat> to any -> ($ext_if)
nat on $ext_if inet from 10.88.0.0/16 to any -> ($ext_if)
```

Enable local filtering:

```bash
echo 'pf_load="YES"' >> /boot/loader.conf
sysctl net.pf.filter_local=1
echo 'net.pf.filter_local=1' >> /etc/sysctl.conf
sysrc pf_enable=YES
service pf restart
```

pf only reads `net.pf.filter_local` when it is enabled, and `/etc/sysctl.conf` is applied before `kld_list` loads modules. Load pf from `/boot/loader.conf` so local jail traffic filtering takes effect at boot. Note that `pf` `rdr` does not redirect host loopback (`localhost:<port>`) traffic even with `net.pf.filter_local=1`—local probes from the host should target the container IP directly via `podman inspect -f '{{.NetworkSettings.IPAddress}}' <container>`.

`sysctl net.pf.filter_local` can read `1` while pf is still ignoring it. It is active when `pfilctl heads` lists `pf:default-out` under `inet-local`.

!!! warning "Containers already running"
    `service pf restart` empties the `<cni-nat>` table, so containers on Compose networks lose outbound access until they are restarted. To apply `net.pf.filter_local=1` without that, run `pfctl -d; pfctl -e`.

## Host Networking

The container shares the host's network stack directly. No separate IP address.

```bash
podman run -d --network=host --name unifi ghcr.io/daemonless/unifi:latest
```

### Use Cases

- Applications needing L2 network discovery (UniFi adopting APs, SmokePing)
- Avoiding NAT overhead
- Simpler setup without pf configuration

!!! note
    Port mapping (`-p`) has no effect in host mode; the application listens on the host IP directly.

| Pros | Cons |
|------|------|
| Simpler setup | Less isolation |
| No pf config needed | Port conflicts possible |
| Better performance | Container sees all host interfaces |

## VNET (Virtual Network Stack)

VNET provides a private, isolated network stack for the jail.

```bash
podman run -d --name gitea \
  --annotation 'org.freebsd.jail.vnet=new' \
  ghcr.io/daemonless/gitea:latest
```

### Use Cases

- Applications managing their own network interfaces or routing (WireGuard, Tailscale)
- Higher isolation than bridge mode

### Limitations

- **Port Forwarding:** Standard `-p` mapping not supported by stock ocijail with VNET. Access via container's internal IP.
- **Kernel Support:** Requires VNET support (default in FreeBSD 13+).

## Container-to-Container Communication

Multi-container apps (like Immich) need services to find each other. FreeBSD has some limitations here compared to Linux.

### Option 1: Host Networking

All containers share the host network and communicate via `localhost`. Simple, but every service binds host ports; with `cni-dnsname` packaged (Option 2), names on a bridge are the better default:

```yaml
services:
  app:
    network_mode: host
    environment:
      - DB_HOSTNAME=localhost
      - REDIS_HOSTNAME=localhost
```

| Pros | Cons |
|------|------|
| No extra setup | Port conflicts possible |
| Works out of the box | Less isolation |
| Matches Linux behavior | Services bind to host ports |

### Option 2: DNS Resolution (cni-dnsname, recommended)

The `cni-dnsname` plugin enables containers to resolve each other by name (e.g., `postgres`, `redis`). This is required for multi-container apps like Immich and Mealie when using podman-compose.

#### Installation

`cni-dnsname` is in the official FreeBSD ports tree as [`sysutils/cni-dnsname`](https://www.freshports.org/sysutils/cni-dnsname/):

```bash
pkg install cni-dnsname
```

!!! note "Recreate existing networks"
    Existing Podman networks (including the default `podman` network) are not updated automatically. Recreate them after installing `cni-dnsname` so DNS is wired into them.

#### Verify Installation

```bash
ls /usr/local/libexec/cni/dnsname
# Should exist
```

With cni-dnsname installed, containers can resolve each other by name:

```bash
# From inside one container, reach another by name
ping immich_postgres
fetch -o - http://immich_server:2283
```

### Option 3: Static IPs

Look up or assign container IPs and use them directly:

```bash
podman inspect -f '{{.NetworkSettings.IPAddress}}' radarr
```

Or create a network with static IPs in your compose file. More complex but avoids both host networking and dnsname.

## LAN & VLAN Networking (`cni-epair`)

For services that require a direct Layer 2 address on a physical LAN or 802.1Q VLAN subnet (UniFi controller adoption, Home Assistant mDNS discovery, or dedicated service VLANs), attach the container through the [`cni-epair`](https://github.com/daemonless/cni-epair) plugin (`pkg install cni-epair`) using DHCP or a static CIDR on a host interface or VLAN parent (such as `igb0` or `vlan20`). In DHCP mode, `cni-epair` runs `dhclient` on the **host** before moving the `epair` into the jail, so nothing runs inside the container (only AppJail DHCP jails require in-jail `dhclient`).

For friendly `.local` hostnames and automatic HTTPS across bridge or LAN containers without exposing raw port numbers, pair with the [Daemonless Reverse Proxy](../reverse-proxy/index.md) appliance. See [fjord's networking guide](https://fjord.daemonless.io/networking/) for automated bridge, LAN/VLAN, and reverse-proxy setup.

## Comparison Summary

| Feature | Bridge (Default) | Host | VNET |
|---------|------------------|------|------|
| **IP Address** | Private (10.88.x.x) | Shared with Host | Own stack (bridged to LAN or NATed) |
| **Port Mapping** | Supported (`-p`) | Not needed | Not supported |
| **Isolation** | High | Low | Very High |
| **Best For** | Most Apps | Network Discovery | VPNs / High Isolation |
| **pf Required** | Yes | No | Depends (No if bridged to LAN, Yes if NATed) |
