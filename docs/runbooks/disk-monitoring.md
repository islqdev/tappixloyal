# Disk Capacity Monitoring

This sampler runs on the Linux host, not inside the application container.
The existing restricted textfile exporter reads numeric results only. It does
not need a host-root or Docker-socket mount.

Before enabling it:

1. Find the actual filesystems containing PostgreSQL, upload volumes and local
   backups. Set each distinct filesystem in `/etc/tappix/disk-targets.json`,
   using `infrastructure/disk-targets.example.json` as a template. Paths must
   already exist. Include external mounts and a nonstandard Docker data root.
2. Keep the config root-owned and not group/world writable. Use the existing
   root-owned `/var/lib/tappix/backup-metrics` directory (0755).
3. Run `node infrastructure/scripts/disk-status.mjs
   /var/lib/tappix/backup-metrics /etc/tappix/disk-targets.json` as root.
4. Install `tappix-disk-status.service` and `.timer` from
   `infrastructure/systemd`; verify `/opt/tappix` and `/usr/bin/node` first.
   Enable the timer with `systemctl enable --now tappix-disk-status.timer`.
5. Deploy the matching Prometheus config and disk rules, check samples arrive
   under `job="tappix-backups"` and perform an isolated alert delivery drill.

Below 10% free for five minutes produces a warning; below 5% free space or
inodes for two minutes is critical. Failed collection leaves the previous
timestamp unchanged; missing/stale collection also alerts.

On an alert, inspect filesystem consumption and stop nonessential writers.
Never delete database volumes, uploads or the only surviving backup to free
space. Retain a verified offsite copy before removing expired local backups.
Use log rotation and review Docker build cache separately from data volumes.

Test low-space events with synthetic metrics or an isolated disposable
filesystem, never by filling the customer-data disk.

This does not survive losing the host by itself. Availability checks and a
backup heartbeat must also run independently. Neither production installation
nor external monitoring is implied by the files in this repository.
