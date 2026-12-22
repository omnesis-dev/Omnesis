// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

using Omnesis.Desktop.Gnome.Controls;
using Omnesis.Desktop.Shared.Protocol;
#if AUTOMATION
using Omnesis.Desktop.Shared.Automation;
#endif

namespace Omnesis.Desktop.Gnome.Views;

internal sealed class DialogView : GtkView<DialogProps>, IOverlay
{
    private readonly DialogEvents events;
    private readonly Kit kit;
    private readonly Adw.Dialog dialog = Adw.Dialog.New();
    private readonly Adw.HeaderBar header = Adw.HeaderBar.New();
    private readonly Gtk.Label subtitle = Gtk.Label.New(null);
    private readonly ListSlot children = new(18);
    private readonly BoxSlot actions = new(Gtk.Box.New(Gtk.Orientation.Horizontal, 6));

    public DialogView(DialogEvents events, Kit kit)
    {
        this.events = events;
        this.kit = kit;
        subtitle.SetWrap(true);
        subtitle.SetXalign(0);
        subtitle.AddCssClass("dim-label");
        Gtk.Box column = Gtk.Box.New(Gtk.Orientation.Vertical, 18);
        column.AddCssClass("omn-dialog");
        column.Append(subtitle);
        column.Append(children.Box);
        children.Box.SetVexpand(true);
        children.Changed += () =>
        {
            foreach (GtkView child in children.Children.Where(child => child.FillsPage)) child.Widget.SetVexpand(true);
        };

        Gtk.ScrolledWindow scroller = Gtk.ScrolledWindow.New();
        scroller.SetPolicy(Gtk.PolicyType.Never, Gtk.PolicyType.Automatic);
        scroller.SetPropagateNaturalHeight(true);
        scroller.SetVexpand(true);
        scroller.SetChild(column);

        actions.Box.AddCssClass("omn-dialog-actions");
        actions.Box.SetHalign(Gtk.Align.End);
        Adw.ToolbarView view = Adw.ToolbarView.New();
        view.AddTopBar(header);
        view.SetContent(scroller);
        view.AddBottomBar(actions.Box);
        dialog.SetChild(view);
        // The shared code closes the dialog, because it may still have to ask something first.
        dialog.SetCanClose(false);
        dialog.OnCloseAttempt += (_, _) => events.Close();
        EventsChanged();
    }

    public override Gtk.Widget Widget => dialog;

    public override void EventsChanged() => header.SetShowEndTitleButtons(events.HasClose);

    public override void Update(DialogProps props, PropertyChanges changes)
    {
        dialog.SetTitle(props.Title);
        subtitle.SetText(props.Subtitle ?? "");
        subtitle.SetVisible(props.Subtitle is not null);
        dialog.SetContentWidth(props.Size switch
        {
            DialogSize.Small => 420,
            null or DialogSize.Medium => 560,
            DialogSize.Large => 800,
        });
    }

    public void Open() => dialog.Present(kit.Window);

    public void Close() => dialog.ForceClose();

    protected override ISlot Slot(string name) => name switch
    {
        Slots.Children => children,
        Slots.Actions => actions,
        _ => base.Slot(name),
    };
}

internal sealed class AlertView : GtkView<AlertProps>, IOverlay
{
    // A question that is still asked this long after an answer needs another one.
    private static readonly TimeSpan LeaveTime = TimeSpan.FromSeconds(1);
    private readonly Kit kit;
    private readonly Adw.AlertDialog dialog = Adw.AlertDialog.New(null, null);
    private readonly ListSlot children = new(12);
    private readonly List<string> known = [];
    private bool answered;

    public AlertView(AlertEvents events, Kit kit)
    {
        this.kit = kit;
        children.Changed += () => dialog.SetExtraChild(children.Children.Any() ? children.Box : null);
        dialog.OnResponse += (_, choice) =>
        {
            if (known.Contains(choice.Response))
            {
                answered = true;
                events.Choose(choice.Response);
                MainLoop.After(LeaveTime, () =>
                {
                    if (known.Count == 0) return;
                    answered = false;
                    Open();
                });
            }
            else
            {
                // Escape, on a question that offers no way out.
                MainLoop.Soon(Open);
            }
        };
    }

    public override Gtk.Widget Widget => dialog;

    public override void Update(AlertProps props, PropertyChanges changes)
    {
        dialog.SetHeading(props.Title);
        dialog.SetBody(props.Message ?? "");
        if (!changes.Has(nameof(AlertProps.Actions))) return;
        foreach (string gone in known.Except(props.Actions.Select(action => action.Id)).ToArray())
        {
            dialog.RemoveResponse(gone);
            known.Remove(gone);
        }

        foreach (AlertAction action in props.Actions)
        {
            string label = action.Title.Replace("_", "__", StringComparison.Ordinal);
            if (known.Contains(action.Id))
            {
                dialog.SetResponseLabel(action.Id, label);
            }
            else
            {
                dialog.AddResponse(action.Id, label);
                known.Add(action.Id);
            }

            dialog.SetResponseEnabled(action.Id, action.Disabled != true);
            dialog.SetResponseAppearance(action.Id, (action.Style ?? AlertActionStyle.Default) switch
            {
                AlertActionStyle.Default or AlertActionStyle.Cancel => Adw.ResponseAppearance.Default,
                AlertActionStyle.Suggested => Adw.ResponseAppearance.Suggested,
                AlertActionStyle.Destructive => Adw.ResponseAppearance.Destructive,
            });
        }

        AlertAction? cancel = props.Actions.FirstOrDefault(action => action.Style == AlertActionStyle.Cancel)
            ?? (props.Actions.Count == 1 ? props.Actions[0] : null);
        dialog.SetCloseResponse(cancel?.Id ?? "none");
        dialog.SetDefaultResponse(props.Actions.FirstOrDefault(action => action.Style == AlertActionStyle.Suggested)?.Id ?? cancel?.Id);
    }

    public void Open() => dialog.Present(kit.Window);

    public void Close()
    {
        known.Clear();
        if (!answered) dialog.ForceClose();
    }

    protected override ISlot Slot(string name) => name == Slots.Children ? children : base.Slot(name);

#if AUTOMATION
    protected override IEnumerable<AutomationPart> Parts() => Automation.Geometry.Responses(dialog, known);
#endif
}
