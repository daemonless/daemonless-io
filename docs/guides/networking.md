---
title: "FreeBSD Container Networking: Bridge, Host, VNET, and VLANs"
description: "Configure container networking on FreeBSD across Podman, AppJail, and fjord: bridge/NAT with pf, host networking, VNET, LAN/VLAN interfaces, and container DNS."
---

# Networking & VLANs

FreeBSD containers support several networking models depending on whether you want isolated private subnets, shared host networking, or dedicated Layer 2 LAN/VLAN addresses.

## Networking Modes at a Glance

| Mode | IP Address | Port Mapping | `pf` Firewall Required? | Best For |
|------|------------|--------------|-------------------------|----------|
| **Private Bridge / Virtual Network** | Private subnet (e.g. `10.88.x.x` or `10.0.0.x`) | Yes (`-p` / `expose`) | Yes (NAT + redirects) | Most apps and multi-container stacks |
| **Host / Shared** | Shared with host | Not needed | No | Simple single-host setups, L2 discovery |
| **VNET / LAN Bridge / VLAN** | Own stack & LAN/VLAN IP (DHCP or static) | Not needed | No (when bridged directly to LAN) | Dedicated LAN IPs, VPNs, UniFi, Home Assistant |

For friendly `*.home.lan` hostnames and automatic HTTPS across bridge or LAN containers without memorizing port numbers, pair with the [Daemonless Reverse Proxy](../reverse-proxy/index.md) appliance.

## Runtime Configuration

=== ":podman-podman: Podman"

    !!! tip "Using Netavark (Podman 5 opt-in / Podman 6 required)"
        The sections below document Podman 5's legacy CNI backend (`cni-dnsname` and `cni-epair`). For the modern **Netavark + `aardvark-dns`** backend—including automated CNI migration (`netavark-migrate`), `pf` sub-anchors that survive `service pf restart`, unmanaged LAN/VLAN bridges, and native DHCP—see the [Netavark for Podman Guide](netavark.md).

    ### Bridge Networking (Default)

    Containers receive a private IP on a CNI bridge (default `10.88.0.0/16`) and expose ports via `pf` redirects:

    ```bash
    podman run -d -p 7878:7878 --name radarr ghcr.io/daemonless/radarr:latest
    ```

    #### `pf.conf` Setup

    Add to `/etc/pf.conf` (replace `em0` with your external interface):

    ```
    ext_if="em0"

    # Podman container networking
    rdr-anchor "cni-rdr/*"
    nat-anchor "cni-rdr/*"
    table <cni-nat>
    nat on $ext_if inet from <cni-nat> to any -> ($ext_if)
    nat on $ext_if inet from 10.88.0.0/16 to any -> ($ext_if)
    ```

    Load `pf` from `/boot/loader.conf` and enable local filtering:

    ```bash
    echo 'pf_load="YES"' >> /boot/loader.conf
    sysctl net.pf.filter_local=1
    echo 'net.pf.filter_local=1' >> /etc/sysctl.conf
    sysrc pf_enable=YES
    service pf restart
    ```

    `pf` only reads `net.pf.filter_local` when it is enabled, and `/etc/sysctl.conf` runs before `kld_list` loads modules. Load `pf` from `/boot/loader.conf` so local jail traffic filtering takes effect at boot. Note that `pf` `rdr` does not hairpin host loopback (`localhost:<port>`)—probe the container IP directly from the host via `podman inspect -f '{{.NetworkSettings.IPAddress}}' <container>`.

    Verify local filtering is active when `pfilctl heads` lists `pf:default-out` under `inet-local`.

    !!! warning "Containers already running"
        `service pf restart` empties the `<cni-nat>` table, so containers on Compose networks lose outbound access until restarted. To apply `net.pf.filter_local=1` without clearing `<cni-nat>`, run `pfctl -d; pfctl -e`.

    ### Host Networking

    Shares the host's network stack directly with no `pf` rules required (useful for L2 discovery such as UniFi or SmokePing; `-p` flags are ignored):

    ```bash
    podman run -d --network=host --name unifi ghcr.io/daemonless/unifi:latest
    ```

    ### Container DNS (`cni-dnsname`, Recommended)

    Install `cni-dnsname` so containers on a Compose or custom network resolve each other by service name (e.g. `postgres`, `redis`):

    ```bash
    pkg install cni-dnsname
    ls /usr/local/libexec/cni/dnsname
    ```

    !!! note "Recreate existing networks"
        Podman only wires `dnsname` into networks created **after** `cni-dnsname` is installed. Recreate existing networks (`podman-compose down && podman network rm <net> && podman-compose up -d`) so DNS is active.

    ### VNET & LAN/VLAN Networking (`cni-epair`, No `pf` Required)

    For a direct Layer 2 address on a physical LAN or 802.1Q VLAN subnet (DHCP or static CIDR) without `pf` NAT or port mappings, attach containers to a host `bridge` via [`cni-epair`](https://github.com/daemonless/cni-epair) (`pkg install cni-epair`).

    1. Create a host bridge on your NIC (or VLAN trunk with `vlanfilter`) in `/etc/rc.conf` (if `em0` currently holds the host's primary IP or DHCP lease, move that address configuration onto `bridge0` per FreeBSD's `if_bridge(4)` rules):

    ```bash
    sysrc cloned_interfaces+="bridge0"
    sysrc ifconfig_bridge0="addm em0 up"
    service netif cloneup
    service netif start bridge0
    ```

    2. Define `/usr/local/etc/cni/net.d/lan-bridge.conflist` pointing `"master"` at the host **bridge** (not the physical NIC):

    ```json
    {
      "cniVersion": "0.4.0",
      "name": "lan-bridge",
      "plugins": [
        {
          "type": "epair",
          "master": "bridge0",
          "ipam": { "type": "dhcp" }
        }
      ]
    }
    ```

    3. Run containers on that network (`--network lan-bridge`):

    ```bash
    podman run -d --name unifi --network lan-bridge ghcr.io/daemonless/unifi:latest
    # Inspect the container's LAN IP (podman inspect returns empty on epair networks)
    podman exec unifi ifconfig
    ```

    !!! warning "`cni-epair` caveats"
        - Do **not** use `podman network create --driver macvlan` on FreeBSD—create a `.conflist` with `"type": "epair"` instead.
        - In DHCP mode, `cni-epair` runs `dhclient` on the **host** before moving the `epair` into the jail, so nothing runs inside the container.
        - `podman inspect` does not report `epair` IPs; check the assigned address with `podman exec <container> ifconfig`.

=== ":appjail-appjail: AppJail"

    ### Virtual Networks (Default for Daemonless Bundles)

    AppJail Virtual Networks give each jail an address on a private bridge (for example `10.0.0.0/24`) with optional NAT and port forwarding via `pf`.

    Set your external interface in `/usr/local/etc/appjail/appjail.conf`:

    ```
    EXT_IF=em0
    ```

    Enable IP forwarding and add AppJail's `pf` anchors to `/etc/pf.conf`:

    ```bash
    sysrc gateway_enable="YES"
    sysctl net.inet.ip.forwarding=1
    sysrc pf_enable="YES"
    sysrc pflog_enable="YES"
    cat << "EOF" >> /etc/pf.conf
    nat-anchor "appjail-nat/jail/*"
    nat-anchor "appjail-nat/network/*"
    rdr-anchor "appjail-rdr/*"
    EOF
    service pf restart
    service pflog restart
    ```

    In `appjail-director.yml`, attach services to the default Virtual Network and expose ports:

    ```yaml
    options:
      - virtualnet: ':<random> default'
      - nat:
    services:
      radarr:
        options:
          - expose: '7878:7878'
    ```

    ### Bridge-Only VNET & IP Aliases (No `pf` Required)

    To attach an AppJail OCI jail directly to an existing host bridge (`bridge0`) with its own LAN IP—requiring **no `pf` rules, no `virtualnet`, no `nat`, and no `expose:`**—configure `bridge:` in `appjail-director.yml` (keep the interface name `<= 12` characters so `sa_`/`sb_` fits `IFNAMSIZ`):

    **Static LAN IP on `bridge0`**

    ```yaml
    services:
      radarr:
        name: radarr
        options:
          - bridge: 'epair:radarr bridge:bridge0'
          - ifconfig: 'sb_radarr:192.168.1.50/24'
          - defaultrouter: '192.168.1.1'
    ```

    **DHCP on `bridge0`**

    ```yaml
    services:
      radarr:
        name: radarr
        options:
          - bridge: 'epair:radarr bridge:bridge0'
          - dhcp: 'sb_radarr'
          - device: 'path bpf unhide'
    ```

    Unlike Podman's `cni-epair`, AppJail DHCP jails run `dhclient` inside the jail (hence `path bpf unhide`). See the [AppJail Networking Handbook](https://appjail.readthedocs.io/en/latest/networking/) for IP aliases and multi-bridge setups.

    ### Container DNS (`appjail-dns` + `dnsmasq`)

    To resolve jails by name on Virtual Networks, configure a stable `resolv.conf` and pair `appjail-dns` with `dnsmasq`:

    ```bash
    # Create a dedicated static interface for dnsmasq
    sysrc cloned_interfaces+="tap0"
    sysrc ifconfig_tap0_name="ajdns"
    sysrc ifconfig_ajdns="inet 172.0.0.1/32"
    service netif cloneup
    service netif start ajdns
    ```

    Point `/usr/local/etc/appjail/appjail.conf` to `/usr/local/etc/appjail/resolv.conf`:

    ```
    DEFAULT_RESOLV_CONF=/usr/local/etc/appjail/resolv.conf
    ```

    Create `/usr/local/etc/appjail/resolv.conf`:

    ```
    nameserver 172.0.0.1
    ```

    Install and start `dnsmasq` and `appjail-dns` (restart `dnsmasq` once the Virtual Network bridge exists):

    ```bash
    pkg install dnsmasq
    sysrc appjail_dns_enable="YES"
    sysrc dnsmasq_enable="YES"
    sysrc dnsmasq_conf="/usr/local/share/appjail/files/dnsmasq.conf"
    touch /var/tmp/appjail-hosts
    service dnsmasq start
    service appjail-dns start
    ```

    Verify resolution with `host <jail-name>`. See [DNS on AppJail Handbook](https://appjail.readthedocs.io/en/latest/networking/DNS/).

=== ":fjord-fjord: fjord"

    fjord automates FreeBSD container networking across both Podman and AppJail:

    - **Host prerequisites:** Checks and configures `pf`, `net.pf.filter_local`, `cni-dnsname`, and `cni-epair` (or AppJail Virtual Networks) during setup.
    - **LAN & VLAN bridges:** Assigns containers their own LAN IP (DHCP or static) directly on your existing host bridge or VLAN without manual `pf` port maps.
    - **Reverse Proxy integration:** Pairs with the Daemonless Reverse Proxy appliance for automatic `*.home.lan` hostnames and HTTPS.

    See the [fjord Networking Guide](https://fjord.daemonless.io/networking/) for bridge, VLAN, and multi-network details.
