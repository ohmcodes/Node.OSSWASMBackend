import { createSocket } from "node:dgram";
import { type NetworkInterfaceInfo, networkInterfaces } from "node:os";

/**
 * The IPv4 address other machines reach this one at, when RUNNER_ADDRESS is not set: the one used for the default
 * route, so Docker bridges, VPN or virtual adapters listed earlier are not picked by accident. Inside a container on a
 * bridge network this is the container's own address: the host's cannot be seen from there (use host networking).
 */
export function detectAddress(): Promise<string> {
  return new Promise((done) => {
    const socket = createSocket("udp4");
    const finish = (address: string) => {
      socket.close();
      done(address);
    };
    socket.once("error", () => finish(firstAddress(networkInterfaces())));
    // Connecting a UDP socket sends nothing; it only asks the system which address it would send from.
    // 192.0.2.1 is reserved for documentation, so it is always reached through the default route.
    socket.connect(53, "192.0.2.1", () => finish(socket.address().address));
  });
}

/**
 * Binds a game server to the address it advertises, so its replies come from there. Without this a server listens on
 * every address and, with host networking, Linux answers the backend container from the Docker bridge address: the
 * relay drops those replies and players time out. Nothing is added when the address is not one of this machine's
 * adapters (a public or forwarded RUNNER_ADDRESS cannot be bound).
 */
export function multihomeArgs(address: string, adapters: NodeJS.Dict<NetworkInterfaceInfo[]> = networkInterfaces()): string[] {
  const own = Object.values(adapters).some((list) => list?.some((a) => a.family === "IPv4" && !a.internal && a.address === address));
  return own ? [`-multihome=${address}`] : [];
}

/** Without a default route (offline LAN): the first real adapter address. */
export function firstAddress(adapters: NodeJS.Dict<NetworkInterfaceInfo[]>): string {
  const all = Object.values(adapters).flatMap((list) => list ?? []);
  return all.find((a) => a.family === "IPv4" && !a.internal && !a.address.startsWith("169.254."))?.address ?? "127.0.0.1";
}
