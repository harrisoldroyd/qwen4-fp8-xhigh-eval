//! Network interface and TCP socket state collectors backed by `/proc/net`.

use std::collections::BTreeMap;
use std::fs;
use std::path::Path;

/// Cumulative byte, packet, error, and drop counters for a single network interface.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct InterfaceCounters {
    pub name: String,
    pub rx_bytes: u64,
    pub rx_packets: u64,
    pub rx_errs: u64,
    pub rx_drop: u64,
    pub tx_bytes: u64,
    pub tx_packets: u64,
    pub tx_errs: u64,
    pub tx_drop: u64,
}

/// Difference between two `InterfaceCounters` readings for the same interface.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct InterfaceDelta {
    pub name: String,
    pub rx_bytes: u64,
    pub rx_packets: u64,
    pub rx_errs: u64,
    pub rx_drop: u64,
    pub tx_bytes: u64,
    pub tx_packets: u64,
    pub tx_errs: u64,
    pub tx_drop: u64,
}

impl InterfaceCounters {
    /// Compute monotonic deltas from `previous` to `self`, saturating at zero if a counter reset.
    pub fn delta_since(&self, previous: &InterfaceCounters) -> InterfaceDelta {
        InterfaceDelta {
            name: self.name.clone(),
            rx_bytes: self.rx_bytes.saturating_sub(previous.rx_bytes),
            rx_packets: self.rx_packets.saturating_sub(previous.rx_packets),
            rx_errs: self.rx_errs.saturating_sub(previous.rx_errs),
            rx_drop: self.rx_drop.saturating_sub(previous.rx_drop),
            tx_bytes: self.tx_bytes.saturating_sub(previous.tx_bytes),
            tx_packets: self.tx_packets.saturating_sub(previous.tx_packets),
            tx_errs: self.tx_errs.saturating_sub(previous.tx_errs),
            tx_drop: self.tx_drop.saturating_sub(previous.tx_drop),
        }
    }

    pub fn total_errors(&self) -> u64 {
        self.rx_errs
            .saturating_add(self.rx_drop)
            .saturating_add(self.tx_errs)
            .saturating_add(self.tx_drop)
    }
}

/// Counts of IPv4/IPv6 TCP sockets grouped by kernel state code.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct TcpStateSummary {
    pub established: u64,
    pub syn_sent: u64,
    pub syn_recv: u64,
    pub fin_wait1: u64,
    pub fin_wait2: u64,
    pub time_wait: u64,
    pub close: u64,
    pub close_wait: u64,
    pub last_ack: u64,
    pub listen: u64,
    pub closing: u64,
    pub other: u64,
}

impl TcpStateSummary {
    pub fn total(&self) -> u64 {
        self.established
            + self.syn_sent
            + self.syn_recv
            + self.fin_wait1
            + self.fin_wait2
            + self.time_wait
            + self.close
            + self.close_wait
            + self.last_ack
            + self.listen
            + self.closing
            + self.other
    }

    pub fn merge(&mut self, rhs: &TcpStateSummary) {
        self.established += rhs.established;
        self.syn_sent += rhs.syn_sent;
        self.syn_recv += rhs.syn_recv;
        self.fin_wait1 += rhs.fin_wait1;
        self.fin_wait2 += rhs.fin_wait2;
        self.time_wait += rhs.time_wait;
        self.close += rhs.close;
        self.close_wait += rhs.close_wait;
        self.last_ack += rhs.last_ack;
        self.listen += rhs.listen;
        self.closing += rhs.closing;
        self.other += rhs.other;
    }
}

/// Aggregated network interface and TCP state telemetry.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct NetSnapshot {
    pub interfaces: BTreeMap<String, InterfaceCounters>,
    pub tcp: TcpStateSummary,
}

impl NetSnapshot {
    pub fn total_rx_bytes(&self) -> u64 {
        self.interfaces.values().map(|i| i.rx_bytes).sum()
    }

    pub fn total_tx_bytes(&self) -> u64 {
        self.interfaces.values().map(|i| i.tx_bytes).sum()
    }

    pub fn compute_deltas(&self, previous: &NetSnapshot) -> Vec<InterfaceDelta> {
        let mut deltas = Vec::new();
        for (name, current) in &self.interfaces {
            if let Some(prev) = previous.interfaces.get(name) {
                deltas.push(current.delta_since(prev));
            }
        }
        deltas
    }
}

/// Parse Linux `/proc/net/dev` text into per-interface counters.
pub fn parse_net_dev(content: &str) -> BTreeMap<String, InterfaceCounters> {
    let mut map = BTreeMap::new();
    for line in content.lines().skip(2) {
        let Some((iface, rest)) = line.split_once(':') else {
            continue;
        };
        let name = iface.trim();
        if name.is_empty() {
            continue;
        }
        let cols: Vec<u64> = rest
            .split_whitespace()
            .filter_map(|s| s.parse::<u64>().ok())
            .collect();
        if cols.len() < 12 {
            continue;
        }
        map.insert(
            name.to_string(),
            InterfaceCounters {
                name: name.to_string(),
                rx_bytes: cols[0],
                rx_packets: cols[1],
                rx_errs: cols[2],
                rx_drop: cols[3],
                tx_bytes: cols[8],
                tx_packets: cols[9],
                tx_errs: cols[10],
                tx_drop: cols[11],
            },
        );
    }
    map
}

/// Parse Linux `/proc/net/tcp` or `/proc/net/tcp6` socket table into state counts.
pub fn parse_proc_net_tcp(content: &str) -> TcpStateSummary {
    let mut summary = TcpStateSummary::default();
    for line in content.lines().skip(1) {
        let cols: Vec<&str> = line.split_whitespace().collect();
        if cols.len() < 4 {
            continue;
        }
        let Ok(state) = u8::from_str_radix(cols[3], 16) else {
            continue;
        };
        match state {
            0x01 => summary.established += 1,
            0x02 => summary.syn_sent += 1,
            0x03 => summary.syn_recv += 1,
            0x04 => summary.fin_wait1 += 1,
            0x05 => summary.fin_wait2 += 1,
            0x06 => summary.time_wait += 1,
            0x07 => summary.close += 1,
            0x08 => summary.close_wait += 1,
            0x09 => summary.last_ack += 1,
            0x0A => summary.listen += 1,
            0x0B => summary.closing += 1,
            _ => summary.other += 1,
        }
    }
    summary
}

pub fn collect_net_snapshot() -> NetSnapshot {
    collect_net_snapshot_from(Path::new("/proc/net"))
}

pub fn collect_net_snapshot_from(net_root: &Path) -> NetSnapshot {
    let mut snapshot = NetSnapshot::default();
    if let Ok(dev_text) = fs::read_to_string(net_root.join("dev")) {
        snapshot.interfaces = parse_net_dev(&dev_text);
    }
    if let Ok(tcp4_text) = fs::read_to_string(net_root.join("tcp")) {
        snapshot.tcp.merge(&parse_proc_net_tcp(&tcp4_text));
    }
    if let Ok(tcp6_text) = fs::read_to_string(net_root.join("tcp6")) {
        snapshot.tcp.merge(&parse_proc_net_tcp(&tcp6_text));
    }
    snapshot
}
