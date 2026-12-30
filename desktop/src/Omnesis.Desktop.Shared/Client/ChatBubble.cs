// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

namespace Omnesis.Desktop.Shared.Client;

/// <summary>A rounded bubble with a small tail at its lower corner: on the left for someone else's words, on the right for the owner's.</summary>
public static class ChatBubble
{
    /// <summary>How far the tail reaches beyond the bubble.</summary>
    public const double Tail = 6;
    private const double LargestRadius = 14;
    /// <summary>How far along its tangents a quarter circle has its control points.</summary>
    private const double Quarter = 0.5522847498;
    private const double Eighth = 0.2652164898;

    public readonly record struct Point(double X, double Y);

    public readonly record struct Curve(Point First, Point Second, Point End);

    /// <summary>The outline, clockwise from the end of the upper left corner when the tail is on the left.</summary>
    public sealed class Outline
    {
        public Outline(double width, double height, bool own)
        {
            double radius = Math.Min(LargestRadius, height / 2);
            double pull = radius * Quarter;
            double left = Tail;
            double centerX = left + radius;
            double centerY = height - radius;
            double middleX = centerX - (radius * Math.Sqrt(0.5));
            double middleY = centerY + (radius * Math.Sqrt(0.5));
            double slant = radius * Eighth * Math.Sqrt(0.5);
            double tip = middleY + 1;
            List<Curve> curves = [];
            Point at = new(left + radius, 0);
            Start = Place(at);
            Line(width - radius, 0);
            To(width - radius + pull, 0, width, radius - pull, width, radius);
            Line(width, height - radius);
            To(width, height - radius + pull, width - radius + pull, height, width - radius, height);
            Line(left + radius, height);
            To(centerX - (radius * Eighth), height, middleX + slant, middleY + slant, middleX, middleY);
            To(middleX - (Tail * 0.4), middleY + 0.5, Tail * 0.15, tip + 0.3, 0, tip);
            To(Tail * 0.15, tip - 0.5, left - (Tail * 0.3), middleY - 1, left, height - radius);
            Line(left, radius);
            To(left, radius - pull, left + radius - pull, 0, left + radius, 0);
            Curves = curves;

            Point Place(Point point) => own ? point with { X = width - point.X } : point;

            void Line(double x, double y) => To(at.X, at.Y, x, y, x, y);

            void To(double firstX, double firstY, double secondX, double secondY, double x, double y)
            {
                at = new Point(x, y);
                curves.Add(new Curve(Place(new Point(firstX, firstY)), Place(new Point(secondX, secondY)), Place(at)));
            }
        }

        public Point Start { get; }

        public IReadOnlyList<Curve> Curves { get; }
    }
}
