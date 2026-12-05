# MakerMind VPS deployment

GitHub runs the existing decision, PostgreSQL, Foundry and browser checks for pull requests and pushes to `main`. After all three jobs pass on `main`, it sends the tested Git revision to the VPS over SSH. The server fetches the public repository and checks that the requested revision is current `main`. GitHub checks the public desk and compares the deployed revision to the tested revision. [Dashboard](https://makermind.fullmetal.finance/desk?mode=live&source=verified) · [Deployed revision](https://makermind.fullmetal.finance/deployment-revision)

## Server configuration

| Path or setting | Purpose |
| --- | --- |
| `/srv/makermind` | Public Git checkout. The deployed checkout is detached at the tested commit. |
| `/usr/local/sbin/makermind-deploy` | Installed copy of `deploy/vps/deploy.sh`. The dedicated CI key can invoke only this entry point. |
| `/etc/makermind/compose.vps.yaml` | Installed Compose override. PostgreSQL stays on the Compose network. The dashboard binds to loopback port 3107. |
| `/etc/makermind/vps.env` | Root-owned configuration containing a generated PostgreSQL password. |
| `/etc/nginx/conf.d/makermind.conf` | HTTPS proxy for `makermind.fullmetal.finance`. HTTP redirects to HTTPS and the activity stream bypasses proxy buffering. |
| `/etc/letsencrypt/renewal-hooks/deploy/makermind-nginx` | Installed copy of `deploy/vps/reload-nginx.sh`. Reloads Nginx after certificate renewal. |
| `/var/lib/makermind/deployed-sha` | Updated after the dashboard is healthy and `/desk` responds. |
| GitHub environment `vps` | Allows deployments from `main`. Holds the restricted `VPS_DEPLOY_SSH_KEY` secret and pinned `VPS_KNOWN_HOSTS` variable. |

On a fresh Ubuntu host, install `docker.io`, `docker-compose-v2`, `nginx`, and `certbot`, then clone `main` into `/srv/makermind`. Install `deploy.sh` and `compose.vps.yaml` at the paths above. Set `MAKERMIND_DATABASE_PASSWORD` in `/etc/makermind/vps.env` with mode 0600 before the first database start. Enable Docker and Nginx. Configure the CI key in root’s `authorized_keys` with `restrict,command="/usr/local/sbin/makermind-deploy"`. Pin the host key in the GitHub environment.

## Public hostname and TLS

Point the `makermind.fullmetal.finance` A record to the VPS and allow incoming TCP on ports 80 and 443. Create the ACME webroot at `/var/www/makermind-acme`. For first issuance, enable only the port 80 block for `makermind.fullmetal.finance` from `deploy/vps/nginx.conf`, then validate and reload Nginx. Request the certificate with `certbot certonly --webroot -w /var/www/makermind-acme -d makermind.fullmetal.finance`. [Certbot webroot documentation](https://eff-certbot.readthedocs.io/en/stable/using.html#webroot)

Once the certificate exists, replace the temporary block with the full `deploy/vps/nginx.conf` at the path above and disable the packaged Nginx default site. Validate with `nginx -t` before reloading. Install the renewal hook with mode 0755, enable `certbot.timer`, and verify renewal with `certbot renew --dry-run --run-deploy-hooks`.

## Operations

To redeploy through CI, run **Verify MakerMind** on `main` from Actions or run `gh workflow run verify.yml --ref main`. On the VPS, an administrator can inspect the service with `docker ps --filter label=com.docker.compose.project=makermind` and `docker logs makermind-dashboard-1`. Replacing the installed wrapper or Nginx config requires a host update.

Images are tagged with the full commit. The script builds before replacing containers. If startup or the desk check fails, it restores the last healthy release using its saved images. PostgreSQL uses the same named volume across releases. Roll back a database schema change with its compatible migration or backup.

The deployed service is the dashboard and its testnet read paths. The separate executor stays stopped. HashPack pairing uses a Reown project ID.
