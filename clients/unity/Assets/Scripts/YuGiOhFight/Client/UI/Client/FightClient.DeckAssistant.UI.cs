using System;
using System.Linq;
using MDPro3.AI;
using MDPro3.Duel.YGOSharp;
using TMPro;
using UnityEngine;
using UnityEngine.EventSystems;
using UnityEngine.UI;

namespace YuGiOhFight.Client.UI.Client
{
    internal sealed class DeckAssistantChatInput : TMP_InputField
    {
        public Func<bool> CanSend;
        public Image FocusBorder;
        private bool pasting, sendRequested;

        public override void OnSelect(BaseEventData selection)
        {
            base.OnSelect(selection);
            if (FocusBorder != null) FocusBorder.color = new Color(.38f, .72f, .74f, .72f);
        }

        public override void OnDeselect(BaseEventData selection)
        {
            base.OnDeselect(selection);
            if (FocusBorder != null) FocusBorder.color = new Color(.35f, .48f, .52f, .45f);
        }

        public bool ConsumeSendRequest()
        {
            bool requested = sendRequested;
            sendRequested = false;
            return requested;
        }

        // Shipping TMP represents Shift+Enter as a vertical tab, but rejects
        // that character by default. Preserve the event's actual modifier.
        protected override bool IsValidChar(char character) => character == '\v' || base.IsValidChar(character);

        protected override void Append(string value)
        {
            bool previous = pasting;
            pasting = true;
            try { base.Append(value); }
            finally { pasting = previous; }
        }

        protected override void Append(char character)
        {
            if (character == '\v') { base.Append('\n'); return; }
            if (!pasting && character == '\n' && CanSend?.Invoke() == true)
            {
                sendRequested = true;
                return;
            }
            base.Append(character);
        }
    }

    internal partial class FightClient
    {
        private static Sprite deckAssistantRoundSurface, deckAssistantRoundBorder;

        private void ReflowDeckAssistant()
        {
            if (DeckAssistantVisible) RenderDeckAssistant();
        }

        private void RenderDeckAssistant(bool followLatest = false, bool focusComposer = false)
        {
            if (page != "editor" || clientEditorUI?.DeckView == null || root == null || editorCollectionHost == null) return;
            bool focused = DeckAssistantInputFocused;
            int anchor = focused ? deckAssistantInput.selectionAnchorPosition : 0;
            int caret = focused ? deckAssistantInput.selectionFocusPosition : 0;
            ClearDeckAssistantSurface();
            if (followLatest) deckAssistantFollowLatest = true;

            // Use the actual pool bounds, including viewport scaling and fullscreen reflow.
            var corners = new Vector3[4]; editorCollectionHost.GetWorldCorners(corners);
            var topLeft = root.InverseTransformPoint(corners[1]);
            var bottomRight = root.InverseTransformPoint(corners[3]);
            float width = bottomRight.x - topLeft.x, height = topLeft.y - bottomRight.y;
            var fill = FightUI.Hex("10212B"); fill.a = .96f;
            var box = FightUI.Panel(root, topLeft.x - root.rect.xMin, root.rect.yMax - topLeft.y, width, height, fill, true, "Deck assistant chat");
            deckAssistantDialog = box;
            HideDeckAssistantPool();
            box.GetComponent<Outline>().effectColor = new Color(.35f, .53f, .56f, .55f);
            box.gameObject.AddComponent<RectMask2D>();
            FightUI.Panel(box, 1, 1, width - 2, 116, new Color(.12f, .22f, .27f, .28f), false, "Chat header");
            DrawDeckAssistantAvatar(box, 20, 20, 44, false);
            var name = FightUI.RawText(box, deckAssistantProfile?.Name ?? FightText.Get("AI 分身"), 78, 18, width - 140, 28, 20, FightUI.Foreground);
            name.enableWordWrapping = false; name.fontStyle = FontStyles.Bold;
            DeckAssistantRoundedPanel(box, 78, 54, 6, 6, new Color(.41f, .74f, .62f), "Assistant status dot");
            deckAssistantActivity = FightUI.Text(box, "可以直接编辑卡组", 92, 46, width - 154, 22, 13, FightUI.Muted);
            var close = FightUI.FocusKey(DeckAssistantChip(box, "×", width - 52, 20, 32, 32, CollapseDeckAssistant), "editor:ai:collapse");
            close.GetComponent<Image>().color = Color.clear;
            close.GetComponentInChildren<TextMeshProUGUI>().gameObject.SetActive(false);
            FightUI.Icon(close.transform, "close", 8, 8, 16, 16, FightUI.Muted);
            FightUI.Hint(close.gameObject, "收起对话 · 保留聊天和进行中的编辑");
            FightUI.FocusKey(DeckAssistantChip(box, "切换分身", 20, 80, 88, 30, ShowDeckAssistantProfiles, !DeckAssistantBusy), "editor:ai:profile");
            var settings = FightUI.FocusKey(DeckAssistantChip(box, "", 116, 80, 32, 30, OpenDeckAssistantSettings, !DeckAssistantBusy), "editor:ai:settings");
            FightUI.Icon(settings.transform, "settings", 8, 7, 16, 16, FightUI.Muted);
            FightUI.Hint(settings.gameObject, "分身设置");
            var clear = FightUI.FocusKey(DeckAssistantChip(box, "清空会话", 156, 80, 80, 30, ClearDeckAssistantConversation), "editor:ai:clear");
            FightUI.Hint(clear.gameObject, "清空聊天记录和草稿，保留当前卡组和撤销记录");
            deckAssistantUndoButton = FightUI.FocusKey(DeckAssistantChip(box, "撤销上一步", width - 126, 80, 106, 30, UndoDeckAssistant,
                !DeckAssistantBusy && clientEditorUI.DeckView.CanImportCardListsLive && DeckAssistantUndoEdit != null), "editor:ai:undo");
            FightUI.Line(box, 20, 120, width - 40, new Color(.52f, .67f, .69f, .12f));

            float readingY = 130, composerY = height - 148, readingHeight = Mathf.Max(80, composerY - readingY - 12);
            var reading = FightUI.Scroll(box, 12, readingY, width - 24, readingHeight, readingHeight, out var scroll);
            deckAssistantScroll = scroll;
            reading.parent.parent.GetComponent<Image>().color = Color.clear;
            float y = 10, chatWidth = width - 40;
            if (deckAssistantHistory.Count == 0)
            {
                if (readingHeight >= 220)
                {
                    var session = FightUI.Text(reading, "新的会话", 0, y, chatWidth, 22, 12, new Color(.58f, .68f, .71f, .7f), TextAlignmentOptions.Center);
                    session.raycastTarget = false; y += 38;
                }
                DrawDeckAssistantBubble(reading, new DeckAssistantTurn { Role = "assistant", Text = FightText.Get(deckAssistantProfile == null
                    ? "请先配置一个 AI 分身，再一起调整卡组。"
                    : "告诉我想保留的核心和调整方向，我会直接更新左侧卡组。") }, chatWidth, ref y);
                if (deckAssistantProfile != null)
                {
                    FightUI.FocusKey(DeckAssistantChip(reading, "优化稳定性", 48, y + 4, 112, 30, () =>
                    {
                        deckAssistantQuestion = FightText.Get("请保留卡组核心，直接调整构筑以提高稳定性，并简要说明改动。");
                        RenderDeckAssistant(false, true);
                    }), "editor:ai:prompt");
                    FightUI.FocusKey(DeckAssistantChip(reading, "补齐额外卡组", 168, y + 4, 112, 30, () =>
                    {
                        deckAssistantQuestion = FightText.Get("请保留主卡组核心，补齐合适的额外卡组，并简要说明选择。");
                        RenderDeckAssistant(false, true);
                    }), "editor:ai:prompt:extra");
                    y += 44;
                }
            }
            foreach (var turn in deckAssistantHistory) DrawDeckAssistantBubble(reading, turn, chatWidth, ref y);
            if (deckAssistantRequest != null)
                DrawDeckAssistantBubble(reading, new DeckAssistantTurn { Role = "assistant", Text = FightText.Get("正在思考…") }, chatWidth, ref y);
            if (!string.IsNullOrEmpty(deckAssistantStatus))
            {
                y += DeckAssistantText(reading, LocalizeDeckAssistantStatus(deckAssistantStatus), 46, y, chatWidth - 54, 14,
                    deckAssistantStatusError ? FightUI.Danger : FightUI.Muted) + 12;
                if (deckAssistantReply?.Proposal != null && deckAssistantStatusError)
                {
                    FightUI.FocusKey(DeckAssistantChip(reading, "按当前构筑重新调整", 46, y, chatWidth - 54, 32, RetryDeckAssistantEdit, !DeckAssistantBusy), "editor:ai:retry");
                    y += 44;
                }
            }
            reading.sizeDelta = new Vector2(width - 24, Mathf.Max(readingHeight, y + 12));
            Canvas.ForceUpdateCanvases();
            float range = Mathf.Max(0, reading.rect.height - scroll.viewport.rect.height);
            scroll.verticalNormalizedPosition = deckAssistantFollowLatest ? (deckAssistantHistory.Count == 0 ? 1 : 0)
                : range > 0 ? 1 - Mathf.Clamp01(deckAssistantScrollOffset / range) : 1;

            FightUI.Panel(box, 1, composerY, width - 2, height - composerY - 1, new Color(.035f, .07f, .09f, .32f), false, "Chat composer");
            FightUI.Line(box, 20, composerY, width - 40, new Color(.52f, .67f, .69f, .12f));
            float inputWidth = width - 40, inputHeight = 84;
            deckAssistantInput = FightUI.FocusKey(FightUI.Input<DeckAssistantChatInput>(box, deckAssistantQuestion, "发消息，聊聊你的构筑想法…", 20, composerY + 14,
                inputWidth, inputHeight, value => deckAssistantQuestion = value, false, true), "editor:ai:question");
            deckAssistantInput.characterLimit = 2000;
            deckAssistantInput.CanSend = () => string.IsNullOrEmpty(UnityEngine.Input.compositionString)
                && Time.frameCount - deckAssistantImeFrame > 1;
            var inputImage = deckAssistantInput.GetComponent<Image>();
            inputImage.sprite = DeckAssistantRoundSprite(false); inputImage.type = Image.Type.Sliced;
            inputImage.color = FightUI.Hex("0C1B23");
            deckAssistantInput.GetComponentInChildren<FightFrame>().gameObject.SetActive(false);
            var inputBorder = FightUI.Node(deckAssistantInput.transform, "Composer focus border", 0, 0, inputWidth, inputHeight).gameObject.AddComponent<Image>();
            inputBorder.sprite = DeckAssistantRoundSprite(true); inputBorder.type = Image.Type.Sliced;
            inputBorder.color = new Color(.35f, .48f, .52f, .45f); inputBorder.raycastTarget = false;
            FightUI.Stretch(inputBorder.rectTransform); deckAssistantInput.FocusBorder = inputBorder;
            FightUI.Place(deckAssistantInput.textViewport, 14, 10, inputWidth - 28, inputHeight - 20);
            FightUI.Place(deckAssistantInput.textComponent.rectTransform, 0, 0, inputWidth - 28, inputHeight - 20);
            deckAssistantInput.textComponent.fontSize = 16; deckAssistantInput.textComponent.lineSpacing = 3;
            if (deckAssistantInput.placeholder is TMP_Text placeholder)
            {
                FightUI.Place(placeholder.rectTransform, 0, 0, inputWidth - 28, inputHeight - 20);
                placeholder.fontSize = 16; placeholder.color = new Color(.55f, .64f, .68f, .75f);
            }
            deckAssistantInput.gameObject.AddComponent<DeckAssistantInputAnchor>().Bind(deckAssistantInput);
            FightUI.Text(box, "Enter 发送 · Shift + Enter 换行", 20, height - 42, width - 132, 28, 11, new Color(.55f, .65f, .69f), TextAlignmentOptions.MidlineLeft);
            deckAssistantSend = FightUI.FocusKey(DeckAssistantChip(box, deckAssistantRequest != null ? "停止" : "发送", width - 108, height - 42, 88, 32, () =>
            {
                if (deckAssistantRequest != null) { CancelDeckAssistantRequest(); RenderDeckAssistant(true, true); }
                else AskDeckAssistant();
            }, deckAssistantRequest != null || !DeckAssistantBusy && deckAssistantProfile != null && !string.IsNullOrWhiteSpace(deckAssistantQuestion)), "editor:ai:send");
            deckAssistantSend.GetComponent<Image>().color = FightUI.Hex("356E61");
            deckAssistantSend.GetComponentInChildren<TextMeshProUGUI>().fontStyle = FontStyles.Bold;
            if (modal != null) modal.SetAsLastSibling();
            if (focused || focusComposer)
            {
                deckAssistantInput.Select(); deckAssistantInput.ActivateInputField();
                if (focused && !focusComposer)
                {
                    deckAssistantInput.selectionAnchorPosition = Mathf.Min(anchor, deckAssistantQuestion.Length);
                    deckAssistantInput.selectionFocusPosition = Mathf.Min(caret, deckAssistantQuestion.Length);
                }
            }
        }

        private static Sprite DeckAssistantRoundSprite(bool border)
        {
            var existing = border ? deckAssistantRoundBorder : deckAssistantRoundSurface;
            if (existing != null) return existing;
            const int size = 64;
            const float radius = 10;
            var texture = new Texture2D(size, size, TextureFormat.RGBA32, false);
            texture.name = border ? "Chat rounded outline" : "Chat rounded surface";
            texture.wrapMode = TextureWrapMode.Clamp; texture.filterMode = FilterMode.Bilinear;
            var pixels = new Color[size * size];
            for (int y = 0; y < size; y++)
                for (int x = 0; x < size; x++)
                {
                    float qx = Mathf.Abs(x - (size - 1) * .5f) - (size * .5f - radius - 1);
                    float qy = Mathf.Abs(y - (size - 1) * .5f) - (size * .5f - radius - 1);
                    float distance = new Vector2(Mathf.Max(qx, 0), Mathf.Max(qy, 0)).magnitude
                        + Mathf.Min(Mathf.Max(qx, qy), 0) - radius;
                    float alpha = Mathf.Clamp01(.5f - distance);
                    if (border) alpha *= Mathf.Clamp01(distance + 1.5f);
                    pixels[y * size + x] = new Color(1, 1, 1, alpha);
                }
            texture.SetPixels(pixels); texture.Apply(false, true);
            var sprite = Sprite.Create(texture, new Rect(0, 0, size, size), new Vector2(.5f, .5f), 100, 0,
                SpriteMeshType.FullRect, new Vector4(12, 12, 12, 12));
            if (border) deckAssistantRoundBorder = sprite; else deckAssistantRoundSurface = sprite;
            return sprite;
        }

        private static RectTransform DeckAssistantRoundedPanel(Transform parent, float x, float y, float width, float height, Color fill, string name)
        {
            var panel = FightUI.Panel(parent, x, y, width, height, fill, false, name);
            var image = panel.GetComponent<Image>(); image.sprite = DeckAssistantRoundSprite(false); image.type = Image.Type.Sliced;
            return panel;
        }

        private void DrawDeckAssistantAvatar(Transform parent, float x, float y, float size, bool user)
        {
            var avatar = DeckAssistantRoundedPanel(parent, x, y, size, size,
                user ? FightUI.Hex("365B53") : FightUI.Hex("28404B"), user ? "Your avatar" : "Assistant avatar");
            avatar.GetComponent<Image>().raycastTarget = false;
            avatar.gameObject.AddComponent<Mask>().showMaskGraphic = true;
            if (user)
            {
                var initial = FightUI.Text(avatar, "你", 0, 0, size, size, 14, FightUI.Foreground, TextAlignmentOptions.Center);
                initial.raycastTarget = false;
            }
            else if (deckAssistantProfile != null) DrawBattleProfileAvatar(avatar, deckAssistantProfile, 2, 2, size - 4);
            else FightUI.Icon(avatar, "diamond", size * .25f, size * .25f, size * .5f, size * .5f, FightUI.Cyan);
        }

        private static Button DeckAssistantChip(Transform parent, string label, float x, float y, float width, float height, Action action, bool enabled = true)
        {
            var node = DeckAssistantRoundedPanel(parent, x, y, width, height, new Color(1, 1, 1, .045f), label);
            var outline = FightUI.Node(node, "Action border", 0, 0, width, height).gameObject.AddComponent<Image>();
            outline.sprite = DeckAssistantRoundSprite(true); outline.type = Image.Type.Sliced;
            outline.color = new Color(.7f, .8f, .83f, .11f); outline.raycastTarget = false; FightUI.Stretch(outline.rectTransform);
            var button = node.gameObject.AddComponent<Button>(); button.targetGraphic = node.GetComponent<Image>(); button.interactable = enabled;
            var colors = button.colors; colors.highlightedColor = new Color(1.45f, 1.5f, 1.5f); colors.selectedColor = colors.highlightedColor;
            colors.pressedColor = new Color(.75f, .85f, .86f); colors.disabledColor = new Color(.5f, .5f, .5f, .6f); colors.fadeDuration = .16f; button.colors = colors;
            button.onClick.AddListener(() => action?.Invoke());
            FightUI.Text(node, label, 6, 0, width - 12, height, 13, enabled ? FightUI.Foreground : FightUI.Muted, TextAlignmentOptions.Center);
            return button;
        }

        private static float DeckAssistantText(Transform parent, string value, float x, float y, float width, float size, Color color)
        {
            var text = FightUI.RawText(parent, value, x, y, width, 32, size, color);
            text.enableWordWrapping = true; text.lineSpacing = 3; text.overflowMode = TextOverflowModes.Overflow;
            float height = Mathf.Max(24, text.GetPreferredValues(value, width, float.PositiveInfinity).y + 6);
            text.rectTransform.sizeDelta = new Vector2(width, height); return height;
        }

        private void DrawDeckAssistantBubble(Transform parent, DeckAssistantTurn turn, float width, ref float y)
        {
            bool user = turn.Role == "user";
            float maxWidth = width - 64;
            var bubble = DeckAssistantRoundedPanel(parent, 48, y, maxWidth, 48, user ? FightUI.Hex("326758") : FightUI.Hex("213640"),
                user ? "Your message" : "Assistant message");
            var body = FightUI.RawText(bubble, turn.Text, 14, 12, maxWidth - 28, 32, 16, FightUI.Foreground);
            body.enableWordWrapping = true; body.lineSpacing = 4; body.overflowMode = TextOverflowModes.Overflow;
            float bubbleWidth = Mathf.Clamp(body.GetPreferredValues(turn.Text, float.PositiveInfinity, float.PositiveInfinity).x + 28, 72, maxWidth);
            var edit = deckAssistantEdits.FirstOrDefault(item => item.Turn == turn);
            if (edit != null) bubbleWidth = maxWidth;
            float x = user ? width - 42 - bubbleWidth : 48;
            float bodyHeight = Mathf.Max(24, body.GetPreferredValues(turn.Text, bubbleWidth - 28, float.PositiveInfinity).y + 4);
            FightUI.Place(bubble, x, y, bubbleWidth, bodyHeight + 24);
            body.rectTransform.sizeDelta = new Vector2(bubbleWidth - 28, bodyHeight);
            DrawDeckAssistantAvatar(parent, user ? width - 32 : 4, y + 2, 32, user);

            float height = bodyHeight + 24;
            if (edit != null)
            {
                FightUI.Line(bubble, 12, height, bubbleWidth - 24, new Color(1, 1, 1, .1f));
                height += 10;
                height += DeckAssistantText(bubble, FightText.Get(edit.Undone ? "已撤销" : "已更新卡组 · 可撤销"), 12, height, bubbleWidth - 24, 13,
                    edit.Undone ? FightUI.Muted : FightUI.Cyan);
                string counts = FightText.Get("主卡组") + " " + edit.Before.Main.Count + " → " + edit.After.Main.Count + "  ·  "
                    + FightText.Get("额外") + " " + edit.Before.Extra.Count + " → " + edit.After.Extra.Count + "  ·  "
                    + FightText.Get("副卡组") + " " + edit.Before.Side.Count + " → " + edit.After.Side.Count;
                height += DeckAssistantText(bubble, counts, 12, height, bubbleWidth - 24, 12, FightUI.Muted);
                FightUI.FocusKey(DeckAssistantChip(bubble, deckAssistantExpandedEdits.Contains(edit.Number) ? "收起改动" : "查看改动", 12, height + 4, 88, 28, () =>
                {
                    if (!deckAssistantExpandedEdits.Add(edit.Number)) deckAssistantExpandedEdits.Remove(edit.Number);
                    RenderDeckAssistant();
                }), "editor:ai:details:" + edit.Number);
                height += 40;
                if (deckAssistantExpandedEdits.Contains(edit.Number))
                {
                    DrawDeckAssistantSection(bubble, bubbleWidth - 24, "主卡组", edit.Before.Main, edit.After.Main, ref height);
                    DrawDeckAssistantSection(bubble, bubbleWidth - 24, "额外卡组", edit.Before.Extra, edit.After.Extra, ref height);
                    DrawDeckAssistantSection(bubble, bubbleWidth - 24, "副卡组", edit.Before.Side, edit.After.Side, ref height);
                }
                height += 8;
            }
            else if (deckAssistantResults.TryGetValue(turn, out string result))
                height += DeckAssistantText(bubble, FightText.Get(result.Contains("not applied") ? "未完成编辑" : "保持当前构筑"), 12, height,
                    bubbleWidth - 24, 13, result.Contains("not applied") ? FightUI.Danger : FightUI.Muted) + 8;
            bubble.sizeDelta = new Vector2(bubbleWidth, height);
            y += Mathf.Max(32, height) + 20;
        }

        private void DrawDeckAssistantSection(Transform parent, float width, string title, System.Collections.Generic.List<int> before,
            System.Collections.Generic.List<int> after, ref float y)
        {
            var changes = before.Concat(after).Distinct().Select(code => new { Code = code, From = before.Count(item => item == code), To = after.Count(item => item == code) })
                .Where(item => item.From != item.To).ToArray();
            if (changes.Length == 0) return;
            y += DeckAssistantText(parent, FightText.Get(title), 12, y, width, 13, FightUI.Gold);
            foreach (var change in changes)
            {
                string name = CardsManager.Get(change.Code)?.Name ?? change.Code.ToString();
                y += DeckAssistantText(parent, (change.To > change.From ? "+" : "−") + Math.Abs(change.To - change.From) + "  " + name,
                    12, y, width, 13, change.To > change.From ? FightUI.Cyan : FightUI.Gold);
            }
            y += 8;
        }
    }
}
