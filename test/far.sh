#!/bin/sh
# Two networks that reach the server on this computer (port 8799) but not each other. Needs root.
#   test/far.sh up && SERVER=ws://10.78.0.1:8799/ PART=12 node test/e2e.js; test/far.sh down
set -e
if [ "$1" = down ]; then
  for n in a b; do ip netns del bsm-$n 2>/dev/null || true; done
  ip addr del 10.78.0.1/32 dev lo 2>/dev/null || true
  exit
fi
ip addr add 10.78.0.1/32 dev lo
i=1
for n in a b; do
  ip netns add bsm-$n
  ip link add bsm-v$n type veth peer name eth0 netns bsm-$n
  ip addr add 10.78.$i.1/24 dev bsm-v$n; ip link set bsm-v$n up
  ip netns exec bsm-$n sh -c "ip link set lo up; ip addr add 10.78.$i.2/24 dev eth0; ip link set eth0 up; ip route add default via 10.78.$i.1"
  i=$((i + 1))
done
echo 0 > /proc/sys/net/ipv4/ip_forward
