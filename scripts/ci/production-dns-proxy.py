#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright (c) 2026 Adrien Conrath

"""Disposable Windows CI DNS proxy; production questions are refused and recorded.

Every resolver on the runner, the runner's own connection to GitHub included,
asks this proxy, so it must keep answering for the whole job.
"""
import asyncio
import json
import socket
import struct
import sys
import time

# Each upstream gets this long to answer one question, and the question is
# sent again at this interval until it does (a resolver's retransmission).
UPSTREAM_WINDOW = 2.0
UPSTREAM_RESEND = 0.5


def question(packet):
    if len(packet) < 12:
        raise ValueError("Short DNS packet")
    labels, offset = [], 12
    while offset < len(packet) and packet[offset]:
        length = packet[offset]
        if length > 63 or offset + length + 1 > len(packet):
            raise ValueError("Invalid DNS question")
        labels.append(packet[offset + 1:offset + length + 1].decode("ascii").lower())
        offset += length + 1
    if offset + 5 > len(packet):
        raise ValueError("Truncated DNS question")
    return ".".join(labels)


def refusal(packet, code):
    return packet[:2] + bytes([0x80 | (packet[2] & 0x79), 0x80 | code]) + packet[4:6] + b"\x00" * 6 + packet[12:]


async def main():
    config = json.load(open(sys.argv[1], encoding="utf-8-sig"))
    loop = asyncio.get_running_loop()
    pending = set()
    # Tests name loopback ports; the runner's resolver uses port 53 on both sides.
    listen_port = int(config.get("listen_port", 53))
    upstream_port = int(config.get("upstream_port", 53))

    async def ask_local(packet, port):
        """A name some test may serve on this runner. Nobody else is asked for it."""
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as local:
            local.setblocking(False)
            try:
                await loop.sock_sendto(local, packet, ("127.0.0.1", port))
                response, _ = await asyncio.wait_for(loop.sock_recvfrom(local, 65535), 2)
                if len(response) >= 12 and response[:2] == packet[:2]:
                    return response
            except (OSError, TimeoutError):
                pass
        return refusal(packet, 3)

    async def ask_udp(server, packet):
        """Ask one upstream over UDP, resending the question while no answer arrives.

        A single lost datagram must not become a failure: clients treat the
        SERVFAIL sent when the window ends as a final answer for their attempt,
        and c-ares gives up after two of them. Strays and answers to other
        questions are ignored rather than ending the wait.
        """
        deadline = loop.time() + UPSTREAM_WINDOW
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as upstream:
            upstream.setblocking(False)
            while loop.time() < deadline:
                resend_at = min(loop.time() + UPSTREAM_RESEND, deadline)
                try:
                    await loop.sock_sendto(upstream, packet, (server, upstream_port))
                except OSError:
                    pass
                while (remaining := resend_at - loop.time()) > 0:
                    try:
                        response, peer = await asyncio.wait_for(
                            loop.sock_recvfrom(upstream, 65535), remaining
                        )
                    except TimeoutError:
                        break
                    except OSError:
                        # Windows reports an earlier datagram's ICMP error here.
                        await asyncio.sleep(max(0, resend_at - loop.time()))
                        break
                    if peer[0] == server and len(response) >= 12 and response[:2] == packet[:2]:
                        return response
        return None

    async def ask_tcp(server, packet):
        reader, writer = await asyncio.wait_for(asyncio.open_connection(server, upstream_port), 2)
        try:
            writer.write(struct.pack("!H", len(packet)) + packet)
            await writer.drain()
            length = struct.unpack("!H", await asyncio.wait_for(reader.readexactly(2), 2))[0]
            return await asyncio.wait_for(reader.readexactly(length), 2)
        finally:
            writer.close()
            await writer.wait_closed()

    async def answer(packet, tcp=False):
        try:
            name = question(packet)
        except (ValueError, UnicodeError):
            return None
        if any(name == suffix or name.endswith("." + suffix) for suffix in config["deny"]):
            with open(config["record"], "a", encoding="utf-8") as out:
                out.write(f"{time.time_ns()} DNS query for {name}\n")
            return refusal(packet, 5)
        for suffix, port in config.get("local", {}).items():
            if name == suffix or name.endswith("." + suffix):
                return await ask_local(packet, port)
        for server in config["upstream"]:
            try:
                response = await (ask_tcp(server, packet) if tcp else ask_udp(server, packet))
            except (OSError, TimeoutError, asyncio.IncompleteReadError):
                continue
            if response is not None and len(response) >= 12 and response[:2] == packet[:2]:
                return response
        return refusal(packet, 2)

    class UDP(asyncio.DatagramProtocol):
        def connection_made(self, transport):
            self.transport = transport

        def datagram_received(self, packet, peer):
            if len(pending) >= 128:
                return

            async def run():
                response = await answer(packet)
                if response is not None:
                    self.transport.sendto(response, peer)

            task = asyncio.create_task(run())
            pending.add(task)
            task.add_done_callback(pending.discard)

    async def tcp(reader, writer):
        try:
            while True:
                length = struct.unpack("!H", await asyncio.wait_for(reader.readexactly(2), 5))[0]
                packet = await asyncio.wait_for(reader.readexactly(length), 5)
                response = await answer(packet, tcp=True)
                if response is None:
                    return
                writer.write(struct.pack("!H", len(response)) + response)
                await writer.drain()
        except (OSError, TimeoutError, asyncio.IncompleteReadError):
            pass
        finally:
            writer.close()
            await writer.wait_closed()

    await loop.create_datagram_endpoint(UDP, local_addr=("127.0.0.1", listen_port))
    server = await asyncio.start_server(tcp, "127.0.0.1", listen_port)
    print("ready", flush=True)
    async with server:
        await server.serve_forever()


if __name__ == "__main__":
    # A client that gives up before its answer arrives makes Windows report
    # the answer's ICMP port-unreachable on the next receive of this socket.
    # The default proactor loop then stops reading the UDP endpoint for good
    # (CPython gh-91227), and every later lookup on the runner goes unanswered
    # until the runner itself loses GitHub. The selector loop reports the error
    # to the protocol and keeps reading.
    with asyncio.Runner(loop_factory=asyncio.SelectorEventLoop) as runner:
        runner.run(main())
