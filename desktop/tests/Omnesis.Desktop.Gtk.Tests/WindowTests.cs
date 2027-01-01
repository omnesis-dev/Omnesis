// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

using System.Runtime.InteropServices;
using System.Text.Json.Nodes;
using Omnesis.Desktop.Gnome.Application;
using Omnesis.Desktop.Gnome.Controls;
using Omnesis.Desktop.Gnome.Host;
using Omnesis.Desktop.Gnome.Views;
using Omnesis.Desktop.Shared.Client;
using Omnesis.Desktop.Shared.Protocol;
using Xunit;

namespace Omnesis.Desktop.Gnome.Tests;

[Collection(Toolkit.Name)]
public sealed class WindowTests
{
    // Longer than an alert waits before it asks an answered question again.
    private static readonly TimeSpan Patience = TimeSpan.FromSeconds(1.6);

    [Fact]
    public void AQuestionThatIsWithdrawnUnansweredLeaves()
    {
        (Kit kit, GtkViewFactory factory) = Open();
        ViewTree tree = new(factory, (_, _, _) => 0);
        tree.Applied += kit.PatchApplied;
        tree.Apply(JsonNode.Parse("""
            [
              {"op":"create","node":1,"kind":"window","parent":0,"slot":"children","index":0,"props":{"title":"Omnesis","layout":"setup"}},
              {"op":"create","node":2,"kind":"alert","parent":1,"slot":"overlays","index":0,"events":["choose"],
               "props":{"title":"Restore version 3?","actions":[{"id":"no","title":"Cancel","style":"cancel"},{"id":"yes","title":"Restore"}]}}
            ]
            """)!.AsArray(), 0);
        Run();
        Assert.NotNull(kit.Window.GetVisibleDialog());

        tree.Apply([new JsonObject { ["op"] = "remove", ["node"] = 2 }], 0);
        Run();
        Assert.Null(kit.Window.GetVisibleDialog());
        kit.Window.Destroy();
    }

    [Theory]
    [InlineData("page")]
    [InlineData("dialog")]
    public void AButtonThatTurnsOffLeavesTheKeyboardWithItsPage(string place)
    {
        (Kit kit, GtkViewFactory factory) = Open();
        ViewTree tree = new(factory, (_, _, _) => 0);
        tree.Applied += kit.PatchApplied;
        tree.RootChanged += view => kit.Toasts.SetChild(((GtkView?)view)?.Widget);
        tree.Apply(JsonNode.Parse("""
            [
              {"op":"create","node":1,"kind":"window","parent":0,"slot":"children","index":0,"props":{"title":"Omnesis","layout":"library"}},
              {"op":"create","node":3,"kind":"pageStack","parent":1,"slot":"children","index":0,"events":["back"],"props":{}},
              {"op":"create","node":4,"kind":"page","parent":3,"slot":"children","index":0,"props":{"title":"Access"}},
              {"op":"create","node":5,"kind":"page","parent":3,"slot":"children","index":1,"props":{"title":"Sources"}}
            ]
            """)!.AsArray(), 0);
        if (place == "dialog")
        {
            tree.Apply(JsonNode.Parse("""[{"op":"create","node":6,"kind":"dialog","parent":1,"slot":"overlays","index":0,"events":["close"],"props":{"title":"All Sources"}}]""")!.AsArray(), 0);
        }

        tree.Apply([new JsonObject
        {
            ["op"] = "create",
            ["node"] = 7,
            ["kind"] = "button",
            ["parent"] = place == "dialog" ? 6 : 5,
            ["slot"] = "children",
            ["index"] = 0,
            ["props"] = new JsonObject { ["title"] = "Allow All" },
        }], 0);
        Run();
        Gtk.Button button = All(kit.Window).OfType<Gtk.Button>().Single(each => All(each).Any(part => part is Gtk.Label label && label.GetText() == "Allow All"));
        Assert.True(button.GrabFocus());

        tree.Apply([new JsonObject { ["op"] = "update", ["node"] = 7, ["props"] = new JsonObject { ["disabled"] = true } }], 0);
        Run();
        Gtk.Widget? focused = kit.Window.GetFocus();
        Assert.NotNull(focused);
        Assert.True(button.IsAncestor(focused));
        Assert.False(focused.GetFocusable());
        kit.Window.Destroy();
    }

    [Fact]
    public void ACardInTheCornerLeavesTheEndOfThePageReachable()
    {
        (Kit kit, GtkViewFactory factory) = Open();
        ViewTree tree = new(factory, (_, _, _) => 0);
        tree.Applied += kit.PatchApplied;
        tree.RootChanged += view => kit.Toasts.SetChild(((GtkView?)view)?.Widget);
        string text = string.Join(@"\n", Enumerable.Repeat("A line of the page.", 80));
        tree.Apply(JsonNode.Parse("""
            [
              {"op":"create","node":1,"kind":"window","parent":0,"slot":"children","index":0,"props":{"title":"Omnesis","layout":"library"}},
              {"op":"create","node":3,"kind":"pageStack","parent":1,"slot":"children","index":0,"events":["back"],"props":{}},
              {"op":"create","node":4,"kind":"page","parent":3,"slot":"children","index":0,"props":{"title":"Access"}},
              {"op":"create","node":5,"kind":"text","parent":4,"slot":"children","index":0,"props":{"text":"LINES"}},
              {"op":"create","node":6,"kind":"button","parent":4,"slot":"children","index":1,"props":{"title":"Last"}},
              {"op":"create","node":7,"kind":"statusCard","parent":4,"slot":"corner","index":0,"events":["close"],"props":{"kind":"info","title":"Update available"}}
            ]
            """.Replace("LINES", text))!.AsArray(), 0);
        Run();
        Gtk.Widget last = Named("Last");
        Gtk.ScrolledWindow scroller = (Gtk.ScrolledWindow)last.GetAncestor(Gtk.ScrolledWindow.GetGType())!;
        Gtk.Adjustment position = scroller.GetVadjustment()!;
        double End() => position.GetUpper() - position.GetPageSize();
        position.SetValue(End());
        Run();
        Assert.True(last.ComputeBounds(kit.Window, out Graphene.Rect button));
        Assert.True(Named("Update available").ComputeBounds(kit.Window, out Graphene.Rect card));
        Assert.True(button.GetY() + button.GetHeight() <= card.GetY(), $"the button ends at {button.GetY() + button.GetHeight()}, the card starts at {card.GetY()}");

        double covered = End();
        tree.Apply([new JsonObject { ["op"] = "remove", ["node"] = 7 }], 0);
        Run();
        Assert.True(End() < covered, "the room for the card stays when it is gone");
        kit.Window.Destroy();

        Gtk.Widget Named(string words) => All(kit.Window).First(each => each is Gtk.Label label && label.GetText() == words);
    }

    /// <remarks>
    /// GTK never forgets all of the listeners that a button with a named action adds to the containers around
    /// it. With one on every page, a dialog took half a minute to open after a few hundred pages.
    /// </remarks>
    [Fact]
    public void NoPageOrDialogHasAButtonThatActsByName()
    {
        (Kit kit, GtkViewFactory factory) = Open();
        ViewTree tree = new(factory, (_, _, _) => 0);
        tree.Applied += kit.PatchApplied;
        tree.RootChanged += view => kit.Toasts.SetChild(((GtkView?)view)?.Widget);
        tree.Apply(JsonNode.Parse("""
            [
              {"op":"create","node":1,"kind":"window","parent":0,"slot":"children","index":0,"props":{"title":"Omnesis","layout":"library"}},
              {"op":"create","node":2,"kind":"sidebar","parent":1,"slot":"sidebar","index":0,"props":{"title":"Omnesis"}},
              {"op":"create","node":3,"kind":"pageStack","parent":1,"slot":"children","index":0,"events":["back"],"props":{}},
              {"op":"create","node":4,"kind":"page","parent":3,"slot":"children","index":0,"props":{"title":"Sources"}},
              {"op":"create","node":5,"kind":"page","parent":3,"slot":"children","index":1,"props":{"title":"Notes"}},
              {"op":"create","node":6,"kind":"dialog","parent":1,"slot":"overlays","index":0,"events":["close"],"props":{"title":"All Sources"}}
            ]
            """)!.AsArray(), 0);
        Run();
        Gtk.Button[] buttons = [.. All(kit.Window).OfType<Gtk.Button>()];
        Assert.Contains(buttons, button => button.GetMapped() && ThemeIcons.NameOn(button) == "window-close-symbolic");
        Assert.Contains(buttons, button => button.GetMapped() && ThemeIcons.NameOn(button) == "go-previous-symbolic");
        Assert.DoesNotContain(buttons, button => button.GetActionName() is not null);
        kit.Window.Destroy();
    }

    [Theory]
    [InlineData(":minimize,maximize,close", "", "minimize maximize close", "", "close")]
    [InlineData("close,minimize:icon", "close minimize", "", "close", "")]
    [InlineData("menu:", "", "", "", "close")]
    [InlineData("", "", "", "", "close")]
    public void TheWindowHasTheButtonsOfTheDesktop(string layout, string start, string end, string dialogStart, string dialogEnd)
    {
        string Names(bool atStart, bool dialog) => string.Join(' ', WindowButtons.Chosen(layout, atStart, dialog));
        Assert.Equal((start, end), (Names(true, false), Names(false, false)));
        Assert.Equal((dialogStart, dialogEnd), (Names(true, true), Names(false, true)));
    }

    [Fact]
    public void TheStartingPageSaysWhatTheFirstPageOfSetupSays()
    {
        (Kit kit, GtkViewFactory factory) = Open();
        using StartingPage page = new(kit, factory);
        kit.Window.SetContent(page.Widget);
        Run();
        Assert.True(page.Widget.GetMapped());
        string setup = File.ReadAllText(Path.Combine(Sources(), "packages/desktop-ui/src/screens/setup/setup.ts"));
        string[] words = [.. Words(page.Widget)];
        Assert.Contains("Omnesis is starting…", words);
        Assert.Contains("Opening Omnesis…", words);
        Assert.Contains("title = \"Omnesis is starting…\"", setup, StringComparison.Ordinal);
        Assert.Contains("#starting(\"Opening Omnesis…\")", setup, StringComparison.Ordinal);
        kit.Window.Destroy();
    }

    [Fact]
    public void AGrowingAnswerStaysInViewToItsLastLine()
    {
        (Kit kit, GtkViewFactory factory) = Open();
        ViewTree tree = new(factory, (_, _, _) => 0);
        tree.Applied += kit.PatchApplied;
        tree.RootChanged += view => kit.Window.SetContent(((GtkView?)view)?.Widget);
        tree.Apply(JsonNode.Parse("""
            [
              {"op":"create","node":1,"kind":"transcript","parent":0,"slot":"children","index":0,"props":{"conversation":"a"}},
              {"op":"create","node":2,"kind":"userMessage","parent":1,"slot":"children","index":0,"props":{"text":"What grows where?"}},
              {"op":"create","node":3,"kind":"answer","parent":1,"slot":"children","index":1,"props":{"blocks":[],"streaming":true}}
            ]
            """)!.AsArray(), 0);
        Run();
        JsonArray blocks = [];
        for (int count = 1; count <= 60; count++)
        {
            blocks.Add(new JsonObject { ["kind"] = "paragraph", ["spans"] = new JsonArray(new JsonObject { ["text"] = $"Bed {count}" }) });
            tree.Apply([new JsonObject { ["op"] = "update", ["node"] = 3, ["props"] = new JsonObject { ["blocks"] = blocks.DeepClone() } }], count);
            GLib.MainContext.Default().Iteration(false);
        }

        Run();
        Gtk.Widget messages = Assert.Single(All(kit.Window), widget => widget.HasCssClass("omn-transcript"));
        Gtk.Viewport viewport = All(kit.Window).OfType<Gtk.Viewport>().First(messages.IsAncestor);
        messages.ComputeBounds(viewport, out Graphene.Rect drawn);
        Assert.True(drawn.GetHeight() > viewport.GetHeight());
        Assert.Equal(viewport.GetHeight(), drawn.GetY() + drawn.GetHeight());
        kit.Window.Destroy();
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public void AConversationOpensAtAnAnswerStillToBeReadAndOtherwiseAtItsEnd(bool atAnswer)
    {
        (Kit kit, GtkViewFactory factory) = Open();
        ViewTree tree = new(factory, (_, _, _) => 0);
        tree.Applied += kit.PatchApplied;
        tree.RootChanged += view => kit.Window.SetContent(((GtkView?)view)?.Widget);
        string beds = string.Join(',', Enumerable.Range(1, 60).Select(bed => $$$"""{"kind":"paragraph","spans":[{"text":"Bed {{{bed}}}"}]}"""));
        tree.Apply(JsonNode.Parse($$$"""
            [
              {"op":"create","node":1,"kind":"transcript","parent":0,"slot":"children","index":0,"props":{"conversation":"a","atAnswer":{{{(atAnswer ? "true" : "false")}}}}},
              {"op":"create","node":2,"kind":"userMessage","parent":1,"slot":"children","index":0,"props":{"text":"What grows where?"}},
              {"op":"create","node":3,"kind":"answer","parent":1,"slot":"children","index":1,"props":{"blocks":[{{{beds}}}]}},
              {"op":"create","node":4,"kind":"userMessage","parent":1,"slot":"children","index":2,"props":{"text":"And in winter?"}},
              {"op":"create","node":5,"kind":"answer","parent":1,"slot":"children","index":3,"props":{"blocks":[{{{beds}}}]}}
            ]
            """)!.AsArray(), 0);
        Run();
        Gtk.Widget messages = Assert.Single(All(kit.Window), widget => widget.HasCssClass("omn-transcript"));
        Gtk.Viewport viewport = All(kit.Window).OfType<Gtk.Viewport>().First(messages.IsAncestor);
        Gtk.Widget answer = messages.GetLastChild()!;
        answer.ComputeBounds(viewport, out Graphene.Rect drawn);
        Assert.True(drawn.GetHeight() > viewport.GetHeight());
        if (atAnswer) Assert.InRange(drawn.GetY(), 0, 40);
        else Assert.InRange(drawn.GetY() + drawn.GetHeight(), viewport.GetHeight() - 40, viewport.GetHeight());
        kit.Window.Destroy();
    }

    [Fact]
    public void AMessagePastedInSeveralLinesShowsWhole()
    {
        (Kit kit, GtkViewFactory factory) = Open();
        ViewTree tree = new(factory, (_, _, _) => 0);
        tree.Applied += kit.PatchApplied;
        tree.RootChanged += view => kit.Window.SetContent(((GtkView?)view)?.Widget);
        tree.Apply(JsonNode.Parse("""
            [
              {"op":"create","node":1,"kind":"stack","parent":0,"slot":"children","index":0,"props":{"align":"fill"}},
              {"op":"create","node":2,"kind":"composer","parent":1,"slot":"children","index":0,"props":{"value":"","placeholder":"Ask","focus":1}}
            ]
            """)!.AsArray(), 0);
        Run();
        Gtk.TextView view = Assert.Single(All(kit.Window).OfType<Gtk.TextView>());
        Gtk.TextBuffer buffer = view.GetBuffer();
        string text = string.Join("\n", Enumerable.Range(1, 9).Select(line => $"Bed {line}"));
        buffer.InsertAtCursor(text, -1);
        view.ScrollMarkOnscreen(buffer.GetInsert());
        Run();
        Gtk.Adjustment down = view.GetVadjustment()!;
        Assert.Equal(0, down.GetValue());
        kit.Window.Destroy();
    }

    [Fact]
    public void AScreenReaderHasANameForEveryTabAndList()
    {
        (Kit kit, GtkViewFactory factory) = Open();
        ViewTree tree = new(factory, (_, _, _) => 0);
        tree.RootChanged += view => kit.Window.SetContent(((GtkView?)view)?.Widget);
        tree.Apply(JsonNode.Parse("""
            [
              {"op":"create","node":1,"kind":"stack","parent":0,"slot":"children","index":0,"props":{}},
              {"op":"create","node":2,"kind":"tabs","parent":1,"slot":"children","index":0,"events":["select"],
               "props":{"selected":"a","items":[{"id":"a","title":"General"},{"id":"b","title":"Requests","count":3}]}},
              {"op":"create","node":3,"kind":"group","parent":1,"slot":"children","index":1,"props":{"title":"Your library"}},
              {"op":"create","node":4,"kind":"row","parent":3,"slot":"children","index":0,"props":{"title":"On this computer"}}
            ]
            """)!.AsArray(), 0);
        Run();
        Gtk.Widget[] widgets = [.. All(kit.Window)];
        Gtk.ToggleButton[] tabs = [.. widgets.OfType<Gtk.ToggleButton>().Where(button => button.HasCssClass("omn-tab"))];
        Assert.Equal(2, tabs.Length);
        AssertNamed("General", tabs[0]);
        AssertNamed("Requests, 3", tabs[1]);
        AssertNamed("Your library", Assert.Single(widgets.OfType<Gtk.ListBox>(), list => list.GetMapped()));
        kit.Window.Destroy();
    }

    [Fact]
    public void AScreenReaderHearsWhoseActionsAMenuHolds()
    {
        (Kit kit, GtkViewFactory factory) = Open();
        ViewTree tree = new(factory, (_, _, _) => 0);
        tree.RootChanged += view => kit.Window.SetContent(((GtkView?)view)?.Widget);
        tree.Apply(JsonNode.Parse("""
            [
              {"op":"create","node":1,"kind":"stack","parent":0,"slot":"children","index":0,"props":{}},
              {"op":"create","node":2,"kind":"group","parent":1,"slot":"children","index":0,"props":{}},
              {"op":"create","node":3,"kind":"row","parent":2,"slot":"children","index":0,"events":["menu"],
               "props":{"title":"Kitchen speaker","menu":[{"id":"a","title":"Remove"}]}},
              {"op":"create","node":4,"kind":"table","parent":1,"slot":"children","index":1,"events":["menu"],
               "props":{"label":"Files","columns":[{"id":"name","title":"Name"}],
                        "rows":[{"id":"one","cells":[{"text":"Race plan"}],"menu":[{"id":"a","title":"Delete"}]}]}}
            ]
            """)!.AsArray(), 0);
        Run();
        Gtk.Widget[] buttons = [.. All(kit.Window).OfType<Gtk.MenuButton>().Where(button => button.GetMapped()).Select(button => button.GetFirstChild()!)];
        Assert.Equal(2, buttons.Length);
        AssertNamed("More actions for Kitchen speaker", buttons[0]);
        AssertNamed("More actions for Race plan", buttons[1]);
        kit.Window.Destroy();
    }

    [Fact]
    public void AScreenReaderHearsWhatAnAlertAsks()
    {
        (Kit kit, GtkViewFactory factory) = Open();
        ViewTree tree = new(factory, (_, _, _) => 0);
        tree.Applied += kit.PatchApplied;
        tree.Apply(JsonNode.Parse("""
            [
              {"op":"create","node":1,"kind":"window","parent":0,"slot":"children","index":0,"props":{"title":"Omnesis","layout":"setup"}},
              {"op":"create","node":2,"kind":"alert","parent":1,"slot":"overlays","index":0,"events":["choose"],
               "props":{"title":"Delete this note?","message":"Omnesis forgets it.","actions":[{"id":"no","title":"Cancel","style":"cancel"}]}}
            ]
            """)!.AsArray(), 0);
        Run();
        Gtk.Widget dialog = Assert.IsAssignableFrom<Gtk.Widget>(kit.Window.GetVisibleDialog());
        AssertNamed("Delete this note?", dialog);
        AssertDescribed("Omnesis forgets it.", dialog);
        kit.Window.Destroy();
    }

    [Fact]
    public void AnAlertThatLostTheKeyboardGetsItBackOnItsOwnButton()
    {
        (Kit kit, GtkViewFactory factory) = Open();
        DialogFocus.Keep(kit.Window);
        ViewTree tree = new(factory, (_, _, _) => 0);
        tree.Applied += kit.PatchApplied;
        tree.Apply(JsonNode.Parse("""
            [
              {"op":"create","node":1,"kind":"window","parent":0,"slot":"children","index":0,"props":{"title":"Omnesis","layout":"setup"}},
              {"op":"create","node":2,"kind":"alert","parent":1,"slot":"overlays","index":0,"events":["choose"],
               "props":{"title":"Choose another folder","actions":[{"id":"ok","title":"OK"}]}}
            ]
            """)!.AsArray(), 0);
        Run();
        Adw.Dialog dialog = Assert.IsAssignableFrom<Adw.Dialog>(kit.Window.GetVisibleDialog());
        kit.Window.SetFocus(null);
        Run();
        Assert.NotNull(dialog.GetDefaultWidget());
        Assert.Equal(dialog.GetDefaultWidget(), kit.Window.GetFocus());
        kit.Window.Destroy();
    }

    [Fact]
    public void EscapeInASearchFieldClearsItThenLeavesTheDialog()
    {
        (Kit kit, GtkViewFactory factory) = Open();
        List<string> sent = [];
        ViewTree tree = new(factory, (_, name, _) =>
        {
            sent.Add(name);
            return 0;
        });
        tree.Applied += kit.PatchApplied;
        tree.Apply(JsonNode.Parse("""
            [
              {"op":"create","node":1,"kind":"window","parent":0,"slot":"children","index":0,"props":{"title":"Omnesis","layout":"setup"}},
              {"op":"create","node":2,"kind":"dialog","parent":1,"slot":"overlays","index":0,"events":["close"],"props":{"title":"Search in"}},
              {"op":"create","node":3,"kind":"searchField","parent":2,"slot":"children","index":0,"events":["change"],"props":{"value":"note","placeholder":"Find a source"}}
            ]
            """)!.AsArray(), 0);
        Run();
        Gtk.SearchEntry entry = Assert.Single(All(kit.Window).OfType<Gtk.SearchEntry>());
        PressEscape(entry);
        Assert.Equal("", entry.GetText());
        Assert.DoesNotContain("close", sent);
        PressEscape(entry);
        Assert.Contains("close", sent);
        kit.Window.Destroy();
    }

    [Fact]
    public void ACardThatAnswersTheOwnerIsScrolledTo()
    {
        (Kit kit, GtkViewFactory factory) = Open();
        ViewTree tree = new(factory, (_, _, _) => 0);
        tree.RootChanged += view => kit.Window.SetContent(((GtkView?)view)?.Widget);
        string rows = string.Join(',', Enumerable.Range(0, 60).Select(index =>
            $$$"""{"op":"create","node":{{{index + 10}}},"kind":"row","parent":2,"slot":"children","index":{{{index}}},"props":{"title":"Row {{{index}}}"}}"""));
        tree.Apply(JsonNode.Parse($$$"""
            [
              {"op":"create","node":1,"kind":"page","parent":0,"slot":"children","index":0,"props":{"title":"Settings"}},
              {"op":"create","node":2,"kind":"group","parent":1,"slot":"children","index":0,"props":{}},
              {{{rows}}}
            ]
            """)!.AsArray(), 0);
        Run();
        Gtk.Adjustment place = All(kit.Window).OfType<Gtk.ScrolledWindow>().Select(scroller => scroller.GetVadjustment()!)
            .Single(adjustment => adjustment.GetUpper() > adjustment.GetPageSize() + 200);
        double end = place.GetUpper() - place.GetPageSize();
        place.SetValue(end);
        Run();
        Assert.Equal(end, place.GetValue());
        tree.Apply(JsonNode.Parse("""
            [{"op":"create","node":3,"kind":"statusCard","parent":1,"slot":"children","index":0,"props":{"kind":"failed","title":"The reset did not finish.","reveal":true}}]
            """)!.AsArray(), 0);
        Run();
        Assert.InRange(place.GetValue(), 0, 40);
        kit.Window.Destroy();
    }

    [Fact]
    public void ChipsThatWrapBelowCentredTextAreCentredToo()
    {
        (Kit kit, GtkViewFactory factory) = Open();
        ViewTree tree = new(factory, (_, _, _) => 0);
        tree.RootChanged += view => kit.Window.SetContent(((GtkView?)view)?.Widget);
        tree.Apply(JsonNode.Parse("""
            [
              {"op":"create","node":1,"kind":"empty","parent":0,"slot":"children","index":0,"props":{"title":"Find something"}},
              {"op":"create","node":2,"kind":"chips","parent":1,"slot":"children","index":0,"events":["select"],
               "props":{"label":"Examples","items":[
                 {"id":"a","title":"Everything that arrived in the first week of last month, from anybody at all"},
                 {"id":"b","title":"Every note that mentions the harbour run, the volunteers or the timing mats"},
                 {"id":"c","title":"Whatever I wrote down myself about the water stations and the paper cups"}]}}
            ]
            """)!.AsArray(), 0);
        Run();
        Gtk.Widget last = All(kit.Window).Last(widget => widget.HasCssClass("omn-chip"));
        Assert.True(last.ComputeBounds(kit.Window, out Graphene.Rect bounds));
        double middle = bounds.GetX() + (bounds.GetWidth() / 2);
        Assert.InRange(middle, (kit.Window.GetWidth() / 2.0) - 2, (kit.Window.GetWidth() / 2.0) + 2);
        kit.Window.Destroy();
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public void ANarrowListCutsNeitherTheStateOfARowNorTheCommandOfItsGroup(bool startsNarrow)
    {
        (Kit kit, GtkViewFactory factory) = Open();
        kit.Window.SetDefaultSize(360, 600);
        kit.Narrow = startsNarrow;
        ViewTree tree = new(factory, (_, _, _) => 0);
        tree.Applied += kit.PatchApplied;
        tree.RootChanged += view => kit.Window.SetContent(((GtkView?)view)?.Widget);
        tree.Apply(JsonNode.Parse("""
            [
              {"op":"create","node":1,"kind":"group","parent":0,"slot":"children","index":0,
               "props":{"title":"Access levels","description":"What an assistant may read."}},
              {"op":"create","node":2,"kind":"button","parent":1,"slot":"actions","index":0,"events":["activate"],
               "props":{"title":"New Access Level","icon":{"symbol":"add"}}},
              {"op":"create","node":3,"kind":"row","parent":1,"slot":"children","index":0,"events":["activate"],
               "props":{"title":"When is the harbour run?","subtitle":"Harbour assistant","value":"Yesterday, 14:42",
                        "status":{"kind":"ready","label":"No private information"}}}
            ]
            """)!.AsArray(), 0);
        kit.Narrow = true;
        Run();
        string[] words = ["New Access Level", "No private information"];
        Gtk.Label[] labels = [.. All(kit.Window).OfType<Gtk.Label>().Where(label => words.Contains(label.GetText()))];
        Assert.Equal(2, labels.Length);
        Assert.All(labels, label => Assert.False(label.GetLayout().IsEllipsized()));
        Assert.True(Top(LabelOf(words[0])) > Top(LabelOf("Access levels")));
        Assert.True(Top(LabelOf(words[0])) < Top(LabelOf("Harbour assistant")));
        Assert.True(Top(LabelOf("What an assistant may read.")) > Top(LabelOf("Harbour assistant")));
        Assert.True(Top(LabelOf(words[1])) > Top(LabelOf("Harbour assistant")));

        kit.Narrow = false;
        Run();
        Assert.True(Top(LabelOf(words[0])) < Top(LabelOf("Harbour assistant")));
        Assert.True(Left(LabelOf(words[1])) > Left(LabelOf("Harbour assistant")) + 40);
        kit.Window.Destroy();

        Gtk.Label LabelOf(string text) => All(kit.Window).OfType<Gtk.Label>().First(label => label.GetText() == text);
        float Top(Gtk.Widget widget) => BoundsOf(widget).GetY();
        float Left(Gtk.Widget widget) => BoundsOf(widget).GetX();
        Graphene.Rect BoundsOf(Gtk.Widget widget)
        {
            Assert.True(widget.ComputeBounds(kit.Window, out Graphene.Rect bounds));
            return bounds;
        }
    }

    [Fact]
    public void ANarrowRowShowsAllOfItsValueAndItsButtons()
    {
        (Kit kit, GtkViewFactory factory) = Open();
        kit.Window.SetDefaultSize(360, 600);
        kit.Narrow = true;
        ViewTree tree = new(factory, (_, _, _) => 0);
        tree.Applied += kit.PatchApplied;
        tree.RootChanged += view => kit.Window.SetContent(((GtkView?)view)?.Widget);
        tree.Apply(JsonNode.Parse("""
            [
              {"op":"create","node":1,"kind":"group","parent":0,"slot":"children","index":0,"props":{}},
              {"op":"create","node":2,"kind":"row","parent":1,"slot":"children","index":0,"events":["activate"],
               "props":{"title":"Answers questions","value":"Your own server · garden-1"}},
              {"op":"create","node":3,"kind":"row","parent":1,"slot":"children","index":1,
               "props":{"title":"Backup of the harbour library","subtitle":"Saved this morning, 12 MB"}},
              {"op":"create","node":4,"kind":"menuButton","parent":3,"slot":"trailing","index":0,"events":["choose"],
               "props":{"title":"Save a Copy","items":[{"id":"a","title":"As it is"}]}},
              {"op":"create","node":5,"kind":"button","parent":3,"slot":"trailing","index":1,"events":["activate"],
               "props":{"title":"Restore"}},
              {"op":"create","node":6,"kind":"row","parent":1,"slot":"children","index":2,"events":["activate"],
               "props":{"title":"Search model","value":"Ready"}},
              {"op":"create","node":7,"kind":"row","parent":1,"slot":"children","index":3,"events":["menu"],
               "props":{"title":"garden-computer","subtitle":"Connect it to keep its sources updating",
                        "status":{"kind":"attention","label":"Needs reconnecting"},"menu":[{"id":"a","title":"Remove"}]}},
              {"op":"create","node":8,"kind":"button","parent":7,"slot":"trailing","index":0,"events":["activate"],
               "props":{"title":"Reconnect"}}
            ]
            """)!.AsArray(), 0);
        Run();
        string[] below = ["Your own server · garden-1", "Save a Copy", "Restore", "Needs reconnecting", "Reconnect"];
        Assert.All(below, text => Assert.False(LabelOf(text).GetLayout().IsEllipsized()));
        Assert.True(Top(below[0]) > Top("Answers questions"));
        Assert.True(Top(below[1]) > Top("Saved this morning, 12 MB"));
        Assert.True(Top(below[2]) > Top("Saved this morning, 12 MB"));
        Assert.True(Top(below[3]) > Top("Connect it to keep its sources updating"));
        Assert.InRange(Top("Ready") - Top("Search model"), -4, 4);
        kit.Window.Destroy();

        Gtk.Label LabelOf(string text) => All(kit.Window).OfType<Gtk.Label>().First(label => label.GetText() == text);
        float Top(string text)
        {
            Assert.True(LabelOf(text).ComputeBounds(kit.Window, out Graphene.Rect bounds));
            return bounds.GetY();
        }
    }

    [Fact]
    public void CommandsOfANarrowPageTakeAsManyLinesAsTheyNeed()
    {
        (Kit kit, GtkViewFactory factory) = Open();
        kit.Window.SetDefaultSize(360, 600);
        kit.Narrow = true;
        ViewTree tree = new(factory, (_, _, _) => 0);
        tree.Applied += kit.PatchApplied;
        tree.RootChanged += view =>
        {
            Adw.NavigationView pages = Adw.NavigationView.New();
            if (view is PageView page) pages.Add(page.Page);
            kit.Window.SetContent(pages);
        };
        tree.Apply(JsonNode.Parse("""
            [
              {"op":"create","node":1,"kind":"page","parent":0,"slot":"children","index":0,"props":{"title":"Assistants"}},
              {"op":"create","node":2,"kind":"button","parent":1,"slot":"actions","index":0,"events":["activate"],
               "props":{"title":"Every privacy policy there is"}},
              {"op":"create","node":3,"kind":"button","parent":1,"slot":"actions","index":1,"events":["activate"],
               "props":{"title":"Connect another assistant…"}},
              {"op":"create","node":5,"kind":"statusCard","parent":1,"slot":"banner","index":0,
               "props":{"kind":"attention","title":"A device is asking to use your library."}},
              {"op":"create","node":6,"kind":"button","parent":5,"slot":"actions","index":0,"events":["activate"],
               "props":{"title":"Review the device"}},
              {"op":"create","node":7,"kind":"stack","parent":1,"slot":"children","index":0,
               "props":{"direction":"horizontal","justify":"center"}},
              {"op":"create","node":8,"kind":"button","parent":7,"slot":"children","index":0,"events":["activate"],
               "props":{"title":"I Already Have a Library"}},
              {"op":"create","node":9,"kind":"button","parent":7,"slot":"children","index":1,"events":["activate"],
               "props":{"title":"Create My First Library"}},
              {"op":"create","node":4,"kind":"text","parent":1,"slot":"footer","index":0,
               "props":{"text":"What is written below a narrow page wraps, and every line of it is shown."}}
            ]
            """)!.AsArray(), 0);
        Run();
        string[] titles =
        [
            "Every privacy policy there is", "Connect another assistant…", "Review the device",
            "I Already Have a Library", "Create My First Library",
        ];
        Gtk.Label[] shown = [.. All(kit.Window).OfType<Gtk.Label>().Where(label => titles.Contains(label.GetText()))];
        Assert.Equal(titles.Length, shown.Length);
        foreach (Gtk.Label label in shown)
        {
            Assert.False(label.GetLayout().IsEllipsized());
            Assert.True(label.ComputeBounds(kit.Window, out Graphene.Rect bounds));
            Assert.InRange(bounds.GetY() + bounds.GetHeight(), 0, kit.Window.GetHeight());
        }

        kit.Window.Destroy();
    }

    [Fact]
    public void AFieldStaysInSightWhenAFooterTakesItsPlace()
    {
        (Kit kit, GtkViewFactory factory) = Open();
        kit.Window.SetDefaultSize(600, 500);
        ViewTree tree = new(factory, (_, _, _) => 0);
        tree.Applied += kit.PatchApplied;
        tree.RootChanged += view =>
        {
            Adw.NavigationView pages = Adw.NavigationView.New();
            if (view is PageView page) pages.Add(page.Page);
            kit.Window.SetContent(pages);
        };
        string fields = string.Join(",", Enumerable.Range(0, 20).Select(index =>
            $$$"""{"op":"create","node":{{{index + 2}}},"kind":"textRow","parent":1,"slot":"children","index":{{{index}}},"props":{"label":"Field {{{index}}}","value":""}}"""));
        tree.Apply(JsonNode.Parse($$$"""
            [{"op":"create","node":1,"kind":"page","parent":0,"slot":"children","index":0,"props":{"title":"Settings"}},{{{fields}}}]
            """)!.AsArray(), 0);
        Run();
        Gtk.Text lowest = All(kit.Window).OfType<Gtk.Text>().Last(text => Bottom(text) < kit.Window.GetHeight());
        lowest.GrabFocus();
        Run();
        tree.Apply(JsonNode.Parse("""
            [
              {"op":"create","node":90,"kind":"button","parent":1,"slot":"footer","index":0,"events":["activate"],"props":{"title":"Discard Changes"}},
              {"op":"create","node":91,"kind":"button","parent":1,"slot":"footer","index":1,"events":["activate"],"props":{"title":"Save"}}
            ]
            """)!.AsArray(), 0);
        Run();
        Gtk.Label discard = All(kit.Window).OfType<Gtk.Label>().First(label => label.GetText() == "Discard Changes");
        Assert.True(discard.ComputeBounds(kit.Window, out Graphene.Rect footer));
        Assert.InRange(Bottom(lowest), 0, footer.GetY());
        kit.Window.Destroy();

        float Bottom(Gtk.Widget widget)
        {
            Assert.True(widget.ComputeBounds(kit.Window, out Graphene.Rect bounds));
            return bounds.GetY() + bounds.GetHeight();
        }
    }

    [Fact]
    public void ACardIsNoTallerThanWhatItSaysOnAPageWithRoomLeft()
    {
        (Kit kit, GtkViewFactory factory) = Open();
        kit.Window.SetDefaultSize(360, 600);
        kit.Narrow = true;
        ViewTree tree = new(factory, (_, _, _) => 0);
        tree.Applied += kit.PatchApplied;
        tree.RootChanged += view =>
        {
            Adw.NavigationView pages = Adw.NavigationView.New();
            if (view is PageView page) pages.Add(page.Page);
            kit.Window.SetContent(pages);
        };
        tree.Apply(JsonNode.Parse("""
            [
              {"op":"create","node":1,"kind":"page","parent":0,"slot":"children","index":0,"props":{"title":"Updates"}},
              {"op":"create","node":2,"kind":"statusCard","parent":1,"slot":"children","index":0,
               "props":{"kind":"attention","title":"Omnesis was updated","message":"Open it again to use the new version."}},
              {"op":"create","node":3,"kind":"button","parent":2,"slot":"actions","index":0,"events":["activate"],
               "props":{"title":"Reopen Omnesis"}}
            ]
            """)!.AsArray(), 0);
        Run();
        Gtk.Widget card = Assert.Single(All(kit.Window), widget => widget.HasCssClass("omn-status-card"));
        card.Measure(Gtk.Orientation.Vertical, card.GetWidth(), out _, out int natural, out _, out _);
        Assert.InRange(card.GetHeight(), 1, natural);
        kit.Window.Destroy();
    }

    [Theory]
    [InlineData(360, true)]
    [InlineData(900, false)]
    public void ACardMakesRoomForWhatItComesToSay(int width, bool narrow)
    {
        (Kit kit, GtkViewFactory factory) = Open();
        kit.Window.SetDefaultSize(width, 600);
        kit.Narrow = narrow;
        ViewTree tree = new(factory, (_, _, _) => 0);
        tree.Applied += kit.PatchApplied;
        tree.RootChanged += view =>
        {
            Adw.NavigationView pages = Adw.NavigationView.New();
            if (view is PageView page) pages.Add(page.Page);
            kit.Window.SetContent(pages);
        };
        tree.Apply(JsonNode.Parse("""
            [
              {"op":"create","node":1,"kind":"page","parent":0,"slot":"children","index":0,"props":{"title":"Image descriptions"}},
              {"op":"create","node":2,"kind":"statusCard","parent":1,"slot":"children","index":0,
               "props":{"kind":"ready","title":"6 pictures described","message":"Descriptions are written by AI and can be wrong. They are always marked as such."}},
              {"op":"create","node":3,"kind":"button","parent":2,"slot":"actions","index":0,"events":["activate"],
               "props":{"title":"Describe All Again"}}
            ]
            """)!.AsArray(), 0);
        Run();
        tree.Apply(JsonNode.Parse("""
            [
              {"op":"remove","node":3},
              {"op":"update","node":2,"props":{"kind":"off","title":"Image descriptions are off",
               "message":"Turning this on writes a short description of each photo and picture attachment, so searching by words and the assistant can use what it shows. The model reads the small copy your library keeps of each picture."}},
              {"op":"create","node":4,"kind":"text","parent":2,"slot":"children","index":0,
               "props":{"text":"It needs a chat model that can read pictures. Omnesis checks this with a test picture before using a model."}},
              {"op":"create","node":5,"kind":"text","parent":2,"slot":"children","index":1,
               "props":{"text":"Descriptions are written by AI and can be wrong. They are always marked as such."}},
              {"op":"create","node":6,"kind":"text","parent":2,"slot":"children","index":2,
               "props":{"text":"Your library already keeps 6 pictures. You choose whether they are described too when you choose a model."}}
            ]
            """)!.AsArray(), 0);
        Run();
        Gtk.Widget card = Assert.Single(All(kit.Window), widget => widget.HasCssClass("omn-status-card"));
        card.Measure(Gtk.Orientation.Vertical, card.GetWidth(), out int minimum, out _, out _, out _);
        Gtk.Label last = Assert.Single(All(card).OfType<Gtk.Label>(), label => label.GetText().StartsWith("Your library", StringComparison.Ordinal));
        Assert.True(last.TranslateCoordinates(card, 0, last.GetHeight(), out _, out double end));
        Assert.True(end <= card.GetHeight(), $"text ends at {end} in a card of {card.GetHeight()}, which asks for {minimum}");
        kit.Window.Destroy();
    }

    [Fact]
    public void StateOfARowIsReadWholeInANarrowTable()
    {
        (Kit kit, GtkViewFactory factory) = Open();
        kit.Window.SetDefaultSize(360, 600);
        kit.Narrow = true;
        ViewTree tree = new(factory, (_, _, _) => 0);
        tree.Applied += kit.PatchApplied;
        tree.RootChanged += view => kit.Window.SetContent(((GtkView?)view)?.Widget);
        tree.Apply(JsonNode.Parse("""
            [
              {"op":"create","node":1,"kind":"table","parent":0,"slot":"children","index":0,"events":["activate"],
               "props":{"label":"Sources",
                "columns":[{"id":"source","title":"Source","weight":3,"priority":0},
                           {"id":"state","title":"State","weight":2,"priority":0}],
                "rows":[{"id":"files","cells":[
                  {"text":"Local Files on this computer","icon":{"symbol":"computer"}},
                  {"status":{"kind":"attention","label":"Needs reconnecting"}}]}]}}
            ]
            """)!.AsArray(), 0);
        Run();
        Gtk.Label state = Assert.Single(All(kit.Window).OfType<Gtk.Label>(), label => label.GetText() == "Needs reconnecting");
        Assert.Equal(2, state.GetLayout().GetLineCount());
        Assert.False(state.GetLayout().IsEllipsized());
        kit.Window.Destroy();
    }

    [Theory]
    [InlineData("textRow", """{"label":"What should Omnesis remember?","input":"multiline","value":"TEXT"}""")]
    [InlineData("composer", """{"placeholder":"Ask","value":"TEXT"}""")]
    public void TextIsAsHighWhenItsPageComesBackAsWhenItIsTyped(string kind, string props)
    {
        (Kit kit, GtkViewFactory factory) = Open();
        kit.Window.SetDefaultSize(700, 600);
        ViewTree tree = new(factory, (_, _, _) => 0);
        tree.Applied += kit.PatchApplied;
        tree.RootChanged += view =>
        {
            Adw.NavigationView pages = Adw.NavigationView.New();
            if (view is PageView page) pages.Add(page.Page);
            kit.Window.SetContent(pages);
        };

        Gtk.TextView Visit(string text)
        {
            tree.Apply(JsonNode.Parse("""
                [
                  {"op":"create","node":1,"kind":"page","parent":0,"slot":"children","index":0,"props":{"title":"Notes"}},
                  {"op":"create","node":2,"kind":"KIND","parent":1,"slot":"children","index":0,"events":["change"],"props":PROPS}
                ]
                """.Replace("KIND", kind, StringComparison.Ordinal)
                .Replace("PROPS", props.Replace("TEXT", text, StringComparison.Ordinal), StringComparison.Ordinal))!.AsArray(), 0);
            Run();
            return Assert.Single(All(kit.Window).OfType<Gtk.TextView>());
        }

        const string note = "Order more plant labels";
        Gtk.TextView view = Visit("");
        view.GetBuffer().Replace(note);
        Run();
        int typed = view.GetParent()!.GetHeight();
        tree.Apply(JsonNode.Parse("""[{"op":"remove","node":1}]""")!.AsArray(), 0);
        Run();
        Assert.Equal(typed, Visit(note).GetParent()!.GetHeight());
        kit.Window.Destroy();
    }

    [Theory]
    [InlineData("Order more plant labels", 1)]
    [InlineData("Order more plant labels\nand a new hose", 2)]
    public void TextKnowsItsHeightBeforeItIsFirstDrawn(string text, int lines)
    {
        int HeightOf(string words)
        {
            Gtk.TextView view = Gtk.TextView.New();
            view.SetWrapMode(Gtk.WrapMode.WordChar);
            view.GetBuffer().Replace(words);
            TextLayout.Scroll(view, minimumHeight: -1, maximumHeight: 1000)
                .Measure(Gtk.Orientation.Vertical, 600, out _, out int natural, out _, out _);
            return natural;
        }

        // Enough lines to be higher than an empty scroller.
        int line = HeightOf("a\na\na\na\na\na") - HeightOf("a\na\na\na\na");
        Assert.InRange(line, 10, 40);
        Assert.Equal((4 + lines) * line, HeightOf("a\na\na\na\n" + text));
    }

    [Fact]
    public void AHeightAskedWithoutAWidthIsEnoughForWidePictures()
    {
        Gtk.Box tiles = Gtk.Box.New(Gtk.Orientation.Horizontal, 0);
        new TileLayout { MaximumColumns = 2 }.Attach(tiles);
        for (int index = 0; index < 4; index++)
        {
            Gtk.Box picture = Gtk.Box.New(Gtk.Orientation.Horizontal, 0);
            new ProportionLayout { NaturalWidth = 480 }.Attach(picture);
            tiles.Append(picture);
        }

        tiles.Measure(Gtk.Orientation.Vertical, -1, out int least, out _, out _, out _);
        tiles.Measure(Gtk.Orientation.Vertical, 1 << 20, out int wide, out _, out _, out _);
        Assert.InRange(wide, 1, least);
    }

    [Fact]
    public void EveryIconOfARowTakesTheSameWidth()
    {
        (Kit kit, _) = Open();
        int[] widths = [.. new[]
        {
            new Icon { Symbol = SymbolName.Computer },
            new Icon { Symbol = SymbolName.Phone, Asset = "logo" },
            new Icon { Symbol = SymbolName.Phone, Asset = "logo", Template = true },
            new Icon { Symbol = SymbolName.Phone, Badge = true },
        }.Select(icon =>
        {
            using IconImage image = IconImage.ForRow(kit);
            image.Show(icon);
            image.Widget.Measure(Gtk.Orientation.Horizontal, -1, out _, out int width, out _, out _);
            return width;
        })];
        Assert.Equal([28, 28, 28, 28], widths);
        kit.Window.Destroy();
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public void WhatATileHoldsStandsUnderItsWords(bool square)
    {
        (Kit kit, GtkViewFactory factory) = Open();
        ViewTree tree = new(factory, (_, _, _) => 0);
        Gtk.Widget? tile = null;
        tree.RootChanged += view => tile = ((GtkView?)view)?.Widget;
        tree.Apply(JsonNode.Parse("""
            [
              {"op":"create","node":1,"kind":"tile","parent":0,"slot":"children","index":0,"props":{"title":"Connect an assistant","square":SQUARE}},
              {"op":"create","node":2,"kind":"stack","parent":1,"slot":"children","index":0,"props":{"direction":"horizontal"}},
              {"op":"create","node":3,"kind":"icon","parent":2,"slot":"children","index":0,"name":"logo","props":{"size":24,"icon":{"symbol":"chat"}}}
            ]
            """.Replace("SQUARE", square ? "true" : "false", StringComparison.Ordinal))!.AsArray(), 0);
        kit.Window.SetContent(tile);
        Run();
        (double titleStart, double titleMiddle) = Place(All(tile!).First(part => part is Gtk.Label label && label.GetText() == "Connect an assistant"));
        (double logoStart, double logoMiddle) = Place(All(tile!).First(part => part.GetName() == "logo"));
        if (square) Assert.Equal(titleMiddle, logoMiddle, 1.0);
        else Assert.Equal(titleStart, logoStart, 1.0);
        kit.Window.Destroy();

        (double Start, double Middle) Place(Gtk.Widget part)
        {
            Assert.True(part.ComputeBounds(tile!, out Graphene.Rect area));
            return (area.GetX(), area.GetX() + (area.GetWidth() / 2));
        }
    }

    /// <remarks>The line in the first column carries through; a gap between two items would cut it.</remarks>
    [Fact]
    public void ATrailSaysTheDayWhereItChangesAndHasNoGaps()
    {
        (Kit kit, GtkViewFactory factory) = Open();
        ViewTree tree = new(factory, (_, _, _) => 0);
        tree.Applied += kit.PatchApplied;
        tree.RootChanged += view => kit.Toasts.SetChild(((GtkView?)view)?.Widget);
        tree.Apply(JsonNode.Parse("""
            [
              {"op":"create","node":1,"kind":"trail","parent":0,"slot":"children","index":0,"props":{"label":"Sources"}},
              {"op":"create","node":2,"kind":"trailItem","parent":1,"slot":"children","index":0,
               "props":{"title":"Doors","group":"Monday","icon":{"symbol":"mail","color":"#C45A5A"}}},
              {"op":"create","node":3,"kind":"trailItem","parent":1,"slot":"children","index":1,
               "props":{"title":"Tickets","group":"Monday","icon":{"symbol":"mail","color":"#7AAFCB"}}},
              {"op":"create","node":4,"kind":"trailItem","parent":1,"slot":"children","index":2,
               "props":{"title":"Seats","group":"Tuesday","icon":{"symbol":"mail","color":"#7AAFCB"}}}
            ]
            """)!.AsArray(), 0);
        Run();
        Assert.Equal(["Monday", "Tuesday"], Days());

        Gtk.Widget trail = kit.Toasts.GetChild()!;
        double end = 0;
        for (Gtk.Widget? item = trail.GetFirstChild(); item is not null; item = item.GetNextSibling())
        {
            Assert.True(item.ComputeBounds(trail, out Graphene.Rect bounds));
            Assert.Equal(end, bounds.GetY(), 0.5);
            end = bounds.GetY() + bounds.GetHeight();
        }

        // The day moves to the item that is now its first.
        tree.Apply(JsonNode.Parse("""[{"op":"remove","node":2},{"op":"remove","node":4}]""")!.AsArray(), 0);
        Run();
        Assert.Equal(["Monday"], Days());
        kit.Window.Destroy();

        string[] Days() => [.. All(kit.Toasts.GetChild()!).OfType<Gtk.Label>().Where(label => label.GetMapped()).Select(label => label.GetText()).Where(text => text.EndsWith("day", StringComparison.Ordinal))];
    }

    [Fact]
    public void AQuotedNameChangesItsColorWithTheAppearance()
    {
        (Kit kit, GtkViewFactory factory) = Open();
        ViewTree tree = new(factory, (_, _, _) => 0);
        tree.Applied += kit.PatchApplied;
        tree.RootChanged += view => kit.Toasts.SetChild(((GtkView?)view)?.Widget);
        // The bubble takes its colour from the style sheet.
        Gtk.CssProvider look = Gtk.CssProvider.New();
        look.LoadFromString(Look.StyleSheet(dark: false, highContrast: false, variables: false));
        Gtk.StyleContext.AddProviderForDisplay(kit.Window.GetDisplay(), look, 600);
        kit.Appearance.Follow(Theme.Light);
        try
        {
            tree.Apply(JsonNode.Parse("""
                [
                  {"op":"create","node":1,"kind":"quotation","parent":0,"slot":"children","index":0,
                   "props":{"text":"Doors open at seven.","author":"Maya Reeves","spoken":true,"authorColor":"#2A627F","authorDarkColor":"#7AAFCB"}}
                ]
                """)!.AsArray(), 0);
            Run();
            Gtk.Label name = Assert.Single(All(kit.Window).OfType<Gtk.Label>(), label => label.GetText() == "Maya Reeves");
            Assert.Equal("#2a627f", Ink(name));

            kit.Appearance.Follow(Theme.Dark);
            Run();
            Assert.Equal("#7aafcb", Ink(name));
        }
        finally
        {
            kit.Appearance.Follow(Theme.System);
            Gtk.StyleContext.RemoveProviderForDisplay(kit.Window.GetDisplay(), look);
            kit.Window.Destroy();
        }

        static string Ink(Gtk.Label label)
        {
            label.GetColor(out Gdk.RGBA color);
            return $"#{Part(color.Red)}{Part(color.Green)}{Part(color.Blue)}";
        }

        static string Part(float channel) => ((int)Math.Round(channel * 255)).ToString("x2");
    }

    internal static (Kit Kit, GtkViewFactory Factory) Open()
    {
        Adw.ApplicationWindow window = Adw.ApplicationWindow.New(Adw.Application.New(null, Gio.ApplicationFlags.NonUnique));
        Adw.ToastOverlay toasts = Adw.ToastOverlay.New();
        window.SetContent(toasts);
        window.SetDefaultSize(900, 700);
        window.Present();
        Kit kit = new()
        {
            Window = window,
            Toasts = toasts,
            Assets = new AssetStore(),
            Appearance = new Appearance(window),
            ScratchFolder = Path.GetTempPath(),
        };
        return (kit, new GtkViewFactory(kit, new Tray(null, "", _ => { })));
    }

    /// <remarks>GTK says what differs, and nothing when the name is the one expected.</remarks>
    private static void AssertNamed(string name, Gtk.Widget widget) =>
        Assert.Equal(0, CheckText(widget.Handle.DangerousGetHandle(), (int)Gtk.AccessibleProperty.Label, name));

    private static void AssertDescribed(string description, Gtk.Widget widget) =>
        Assert.Equal(0, CheckText(widget.Handle.DangerousGetHandle(), (int)Gtk.AccessibleProperty.Description, description));

    [DllImport("libgtk-4.so.1", EntryPoint = "gtk_test_accessible_check_property")]
    private static extern nint CheckText(nint accessible, int property, [MarshalAs(UnmanagedType.LPUTF8Str)] string text);

    private static IEnumerable<string> Words(Gtk.Widget widget) => All(widget).OfType<Gtk.Label>().Select(label => label.GetText());

    private static IEnumerable<Gtk.Widget> All(Gtk.Widget widget)
    {
        yield return widget;
        for (Gtk.Widget? child = widget.GetFirstChild(); child is not null; child = child.GetNextSibling())
        {
            foreach (Gtk.Widget part in All(child)) yield return part;
        }
    }

    private static string Sources()
    {
        string folder = AppContext.BaseDirectory;
        while (!Directory.Exists(Path.Combine(folder, "packages/desktop-ui"))) folder = Path.GetDirectoryName(folder)!;
        return folder;
    }

    private static void Run()
    {
        DateTime end = DateTime.UtcNow + Patience;
        while (DateTime.UtcNow < end)
        {
            if (!GLib.MainContext.Default().Iteration(false)) Thread.Sleep(5);
        }
    }

    private static void PressEscape(Gtk.Widget widget)
    {
        Gio.ListModel controllers = widget.ObserveControllers();
        for (uint index = 0; index < controllers.GetNItems(); index++)
        {
            if (controllers.GetObject(index) is not Gtk.EventControllerKey { PropagationPhase: Gtk.PropagationPhase.Capture } keys) continue;
            Emit(keys.Handle.DangerousGetHandle(), "key-pressed", Gdk.Constants.KEY_Escape, 0, 0, out bool taken);
            if (taken) return;
        }
        Assert.Fail("Nothing took Escape.");
    }

    [DllImport("libgobject-2.0.so.0", EntryPoint = "g_signal_emit_by_name")]
    private static extern void Emit(
        nint instance, [MarshalAs(UnmanagedType.LPUTF8Str)] string signal, uint key, uint code, uint state, out bool taken);
}
