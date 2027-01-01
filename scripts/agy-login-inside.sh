#!/bin/bash
# scripts/agy-login-check.sh がコンテナの中で root で流す。Google の宛先は偽のサーバー（agy-fake-google.mjs）で、ネットにつながない
set -u
cd /tmp
openssl req -x509 -newkey rsa:2048 -nodes -days 2 -keyout k.pem -out c.pem -subj /CN=fake \
  -addext "subjectAltName=DNS:accounts.google.com,DNS:oauth2.googleapis.com,DNS:www.googleapis.com,DNS:daily-cloudcode-pa.googleapis.com" 2>/dev/null
cp c.pem /usr/local/share/ca-certificates/fake.crt
update-ca-certificates >/dev/null 2>&1
node /check/agy-fake-google.mjs &
sleep 2
REPO=/home/node/work/example/app
repo() {
  su node -s /bin/bash -c "git init -q $REPO && cd $REPO && echo x > keep && git add -A && git -c user.name=t -c user.email=t@example.com commit -qm init"
  COMMIT=$(su node -s /bin/bash -c "git -C $REPO rev-parse HEAD")
}
repo

bad=0
check() { if [ "$2" = "$3" ]; then echo "ok: $1"; else echo "FAIL: $1 (want $2, got $3)"; bad=1; fi; }
has() { case "$3" in *"$2"*) echo "ok: $1" ;; *) echo "FAIL: $1"; printf '%s\n' "$3" | tail -c 800; bad=1 ;; esac; }
task() {
  ACTION_TASK="{\"repo\":\"$REPO\",\"commit\":\"$COMMIT\",\"argv\":[\"action-agy\",\"-p\",\"say ok\"],\"timeoutSec\":200,\"env\":{},\"agy\":true}" \
    su node -s /bin/bash -w ACTION_TASK -c "node /opt/agent-cloud/task.mjs $1 $2"
}
finished() {
  local seen i=0
  while :; do
    seen=$(task read "$1")
    case "$seen" in *'"state":"done"'*) break ;; esac
    i=$((i + 1))
    [ $i -gt 250 ] && break
    sleep 1
  done
  printf '%s' "$seen"
}

task start r_unsigned01 >/dev/null
has "a task fails as signed out before anyone signed in" '"signedOut":true' "$(finished r_unsigned01)"

G=/home/node/.t3/userdata/providers/antigravity/antigravity
su node -s /bin/bash -c "mkdir -p $G && ( sleep 20; echo FAKECODE ) | HOME=/home/node AGY_ACP_FORCE_FILE_STORAGE=1 SSH_CONNECTION='1 2 3 4' GEMINI_HOME=$G timeout 150 agy acp --gemini-dir $G --app-data-dir antigravity-acp --login" >login.out 2>&1
check "the sign-in that the T3 Code page runs succeeds" 0 $?
check "the token is where action looks for it, mode 600" 600 "$(stat -c %a $G/antigravity-acp/antigravity-oauth-token 2>/dev/null)"

: >/tmp/fake.log
task start r_signedin01 >/dev/null
SEEN=$(finished r_signedin01)
has "a headless run calls the API with the token of that sign-in" "daily-cloudcode-pa.googleapis.com/v1internal:loadCodeAssist auth=Bearer FAKEACCESS" "$(cat /tmp/fake.log)"
has "and is not treated as signed out" '"signedOut":false' "$SEEN"

export AGENT_CLOUD_BACKUP_KEY
AGENT_CLOUD_BACKUP_KEY=$(head -c 32 /dev/urandom | base64)
SAVED=$(su node -s /bin/bash -w AGENT_CLOUD_BACKUP_KEY -c "node /opt/agent-cloud/state.mjs save --agy-login")
has "the sign-in is saved on its own" '"login":true' "$SAVED"
rm -rf /home/node/.t3
su node -s /bin/bash -w AGENT_CLOUD_BACKUP_KEY -c "cp /tmp/agent-cloud/save.bin /tmp/agent-cloud/restore.bin && node /opt/agent-cloud/state.mjs restore" >/dev/null
check "restoring it brings the token back, mode 600" 600 "$(stat -c %a $G/antigravity-acp/antigravity-oauth-token 2>/dev/null)"
repo
rm -rf /tmp/agent-cloud/tasks
: >/tmp/fake.log
task start r_restored01 >/dev/null
SEEN=$(finished r_restored01)
has "a headless run after the restore calls the API with it" "daily-cloudcode-pa.googleapis.com/v1internal:loadCodeAssist auth=Bearer FAKEACCESS" "$(cat /tmp/fake.log)"

touch /tmp/hang
T0=$(date +%s)
su node -s /bin/bash -c "cd $REPO && HOME=/home/node ACTION_AGY_TIMEOUT=5 action-agy -p 'say ok'" >/dev/null 2>&1
check "the time limit of action-agy stops the real agy" 124 $?
check "within 60 seconds" yes "$([ $(($(date +%s) - T0)) -lt 60 ] && echo yes || echo no)"
rm /tmp/hang

rm -rf /tmp/agent-cloud/tasks
: >/tmp/fake.log
printf '{"token":{"access_token":"OLD","token_type":"Bearer","refresh_token":"OLDREFRESH","expiry":"2020-01-01T00:00:00Z","expires_in":3600},"auth_method":"consumer"}' >$G/antigravity-acp/antigravity-oauth-token
touch /tmp/deny
task start r_expired001 >/dev/null
SEEN=$(finished r_expired001)
has "an expired sign-in fails the run as signed out" '"signedOut":true' "$SEEN"
has "with exit code 77" '"exitCode":77' "$SEEN"
case "$SEEN" in *accounts.google.com*) echo "FAIL: the sign-in URL is in the output"; bad=1 ;; *) echo "ok: the sign-in URL is not in the output" ;; esac
exit $bad
