# Omnesis for Mac

<!-- impeccable:product-schema 1 -->

## Platform

macOS (SwiftUI, macOS 14 and later)

## Users

People who are not technical. They want their messages, mail, notes and files searchable and
answerable on their own Mac, without learning what a gateway, collector or model role is.

## Product Purpose

Ask questions about your own information, find anything you have collected, and keep collection
healthy, from one native window.

## Operating Context

The Mac app hosts the user's Omnesis library on this Mac, or connects this Mac to a library on
another computer. It offers what the web portal and the phone apps offer, in a native window: Ask,
Search, Sources, People, Tell Omnesis, Devices, Assistants, Audit, Setup and Settings. Collection runs in the background; the window is
how people see what is happening and fix what needs them.

## Capabilities and Constraints

- Feature parity with the web portal and the mobile apps for everything a person does day to day.
  Anything one of them shows, such as an answer's live tool steps with source icons, the Mac shows too.
- Source identity (names, icons, colours, unit nouns) comes from provider descriptors, never from
  source names hardcoded in the app.
- Experimental surfaces stay behind their existing gates.
- Renders and tests use invented data and isolated local services only.

## Product Principles

- One window. Everything opens inside it; nothing stacks a second window.
- Status before text. Every screen leads with whether things are fine, and the one thing to do if not.
- The app keeps itself current. People never press refresh or "check again".
- Plain words. No internal names, codes, command lines or raw errors on screen.
- Everything is visible. No collapsible sections.
- At least as clear and as good-looking as the web portal, on every screen.
