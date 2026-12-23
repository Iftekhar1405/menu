# The first real thermal printer

Everything so far was tried on a pretend printer, which cannot run out of
paper, jam, or draw a letter wrong. Before a shop relies on the app, go through
this once with a real one: about half an hour, on a PC with the app paired.

Printer: ______________ Paper: 58 / 80 mm Connected by: USB / network

| # | Do this | It should | OK? |
|---|---|---|---|
| 1 | Press **Test print** | Come out whole, cut below the last line, nothing cut off at the right | |
| 2 | Change the paper width to the wrong one, and print | Look wrong: lines too short, or wrapped. Change it back | |
| 3 | Accept an order with a long dish name, a variant and a note | Be easy to read from an arm's length | |
| 4 | Accept an order with a Hindi dish name | Have every matra in place, as dark as the English | |
| 5 | Accept ten orders quickly | Print ten KOTs, in order, none missing | |
| 6 | Cancel one dish from an accepted order | Print a slip that says CANCELLED | |
| 7 | Switch the printer off, accept an order, wait a minute | Beep and show red in the app. The board says which KOT did not print | |
| 8 | Switch it on again | Print that KOT once. The board clears | |
| 9 | Pull the cable, accept an order, plug it back | As 7 and 8 | |
| 10 | **Open the lid or take out the paper**, accept an order, wait a minute | See below | |
| 11 | Put the paper back | Write down what comes out: nothing, one or two copies | |
| 12 | Switch the printer off in the middle of a long KOT, and on again | Print it again, marked MAY BE A DUPLICATE, or show it on the board | |
| 13 | Restart the PC in the middle of a KOT, and sign in | Start by itself and print it again, marked MAY BE A DUPLICATE | |
| 14 | Leave it alone for an hour, then accept an order | Print within a few seconds | |

**Number 10 is the one to watch.** Many printers take a ticket into their own
memory without paper, and tell Windows that all is well. The app then says
"Sent to printer", and the paper comes out when the roll is changed, or never.
If this printer does that, staff have to know that the roll is theirs to watch.

If the printer can also be connected over the network, do 1, 7, 8 and 10 again
that way. Give it a fixed address in the router first, or it will be lost after
a restart.

If anything is wrong, keep the paper, and the files in
`%APPDATA%\supermenu KOT Printer\logs`.
