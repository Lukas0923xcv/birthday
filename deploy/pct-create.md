# Container anlegen (Proxmox)

Beispiel für Container **999**: unprivilegiert, Debian 13, 1 Kern, 256 MB RAM,
4 GB Disk, an `vmbr2` (DMZ-Netz), statische IP, Pool `DMZ`, startet
mit dem Host.

Auf dem Proxmox-Host als root:

```bash
# Aktuelles Debian-13-Template finden und herunterladen
pveam update
pveam available --section system | grep debian-13
pveam download local debian-13-standard_13.1-2_amd64.tar.zst   # Namen ggf. anpassen
```

```bash
pct create 999 local:vztmpl/debian-13-standard_13.1-2_amd64.tar.zst \
  --hostname birthday \
  --unprivileged 1 \
  --features nesting=1 \
  --cores 1 \
  --memory 256 \
  --swap 256 \
  --rootfs local-lvm:4 \
  --net0 name=eth0,bridge=vmbr2,ip=192.168.50.20/24,gw=192.168.50.1,firewall=1 \
  --nameserver 192.168.50.1 \
  --searchdomain lan \
  --pool DMZ \
  --onboot 1 \
  --ostype debian \
  --ssh-public-keys /root/.ssh/authorized_keys \
  --password
```

```bash
pct start 999
pct enter 999
```

Anpassen:

- `192.168.50.20/24` und `192.168.50.1` → freie IP und Gateway/DNS deiner DMZ (diese IP trägst du in NPM als Forward-Host ein).
- `local-lvm` → dein Storage.
- `--ssh-public-keys` → Datei mit deinem öffentlichen Schlüssel (oder weglassen).
- `--password` fragt interaktiv nach dem root-Passwort.

`nesting=1` wird von systemd in neueren Debian-Versionen erwartet (sonst
hängen manche Dienste beim Start).
