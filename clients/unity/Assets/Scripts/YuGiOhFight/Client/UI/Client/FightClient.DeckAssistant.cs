using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading;
using MDPro3.AI;
using MDPro3.Duel.YGOSharp;
using TMPro;
using UnityEngine;
using UnityEngine.InputSystem;
using UnityEngine.UI;

namespace YuGiOhFight.Client.UI.Client
{
    internal partial class FightClient
    {
        private sealed class DeckAssistantEdit
        {
            public Deck Before, After;
            public DeckAssistantTurn Turn;
            public string Name;
            public bool UndoDirty, Undone;
            public int Number;
        }

        private string deckAssistantProfileId, deckAssistantQuestion = "", deckAssistantStatus, deckAssistantLastQuestion, deckAssistantNotification;
        private readonly List<DeckAssistantTurn> deckAssistantHistory = new List<DeckAssistantTurn>();
        private readonly List<DeckAssistantEdit> deckAssistantEdits = new List<DeckAssistantEdit>();
        private readonly Dictionary<DeckAssistantTurn, string> deckAssistantResults = new Dictionary<DeckAssistantTurn, string>();
        private AiDuelistProfile deckAssistantProfile;
        private DeckAssistantReply deckAssistantReply;
        private DeckAssistantTurn deckAssistantReplyTurn;
        private Deck deckAssistantBase, deckAssistantProposalContext;
        private bool deckAssistantPendingApply, deckAssistantStatusError;
        private readonly HashSet<int> deckAssistantExpandedEdits = new HashSet<int>();
        private CancellationTokenSource deckAssistantRequest;
        private int deckAssistantVersion, deckAssistantEditNumber, deckAssistantImeFrame = -10;
        private float deckAssistantStartedAt, deckAssistantScrollOffset;
        private bool deckAssistantFollowLatest = true;
        private RectTransform deckAssistantDialog;
        private CanvasGroup deckAssistantPoolMask;
        private DeckAssistantChatInput deckAssistantInput;
        private Button deckAssistantSend, deckAssistantUndoButton;
        private ScrollRect deckAssistantScroll;
        private TextMeshProUGUI deckAssistantActivity;
        private bool DeckAssistantVisible => deckAssistantDialog != null && deckAssistantDialog.gameObject.activeInHierarchy;
        private bool DeckAssistantInputFocused => DeckAssistantVisible && deckAssistantInput != null && (deckAssistantInput.isFocused
            || UnityEngine.EventSystems.EventSystem.current?.currentSelectedGameObject == deckAssistantInput.gameObject);
        private bool DeckAssistantPointerOver => DeckAssistantVisible && Mouse.current != null
            && RectTransformUtility.RectangleContainsScreenPoint(deckAssistantDialog, Mouse.current.position.ReadValue(), null);
        private bool DeckAssistantBusy => deckAssistantRequest != null || deckAssistantPendingApply;
        private DeckAssistantEdit DeckAssistantUndoEdit => deckAssistantEdits.LastOrDefault(edit => !edit.Undone);

        private void ResetDeckAssistant()
        {
            ClearDeckAssistantConversationState();
            deckAssistantEdits.Clear(); deckAssistantEditNumber = 0;
        }

        private void ClearDeckAssistantConversation()
        {
            ClearDeckAssistantConversationState();
            RenderDeckAssistant(true, true);
        }

        private void ClearDeckAssistantConversationState()
        {
            // Invalidate any late reply before dropping its conversation context.
            // Applied deck edits stay available to the existing undo action.
            CancelDeckAssistantRequest();
            deckAssistantHistory.Clear(); deckAssistantResults.Clear();
            deckAssistantQuestion = ""; deckAssistantStatus = deckAssistantNotification = deckAssistantLastQuestion = null;
            deckAssistantReply = null; deckAssistantReplyTurn = null; deckAssistantBase = deckAssistantProposalContext = null;
            deckAssistantStatusError = false; deckAssistantExpandedEdits.Clear();
            deckAssistantScrollOffset = 0; deckAssistantFollowLatest = true;
        }

        private void CancelDeckAssistantRequest()
        {
            ++deckAssistantVersion; deckAssistantPendingApply = false;
            if (deckAssistantRequest != null)
            {
                deckAssistantRequest.Cancel(); deckAssistantRequest = null;
                deckAssistantStatus = "已停止这一轮，可以继续提问。"; deckAssistantStatusError = false;
            }
        }

        private void OpenDeckAssistant()
        {
            if (clientEditorUI?.DeckView == null || !clientEditorUI.DeckView.deckLoaded) return;
            if (modal != null) CloseDialog();
            try
            {
                var profiles = AiDuelistProfileStore.LoadAll();
                string preferred = deckAssistantProfileId ?? ResponsesAiConfigStore.Load().ProfileB;
                deckAssistantProfile = profiles.FirstOrDefault(profile => profile.Id == preferred) ?? profiles.FirstOrDefault();
                deckAssistantProfileId = deckAssistantProfile?.Id;
            }
            catch (AiConfigurationException error) { deckAssistantProfile = null; deckAssistantStatus = error.Message; deckAssistantStatusError = true; }
            deckAssistantNotification = null;
            RenderDeckAssistant();
        }

        private void RememberDeckAssistantScroll()
        {
            if (deckAssistantScroll == null || deckAssistantScroll.content == null) return;
            float range = Mathf.Max(0, deckAssistantScroll.content.rect.height - deckAssistantScroll.viewport.rect.height);
            deckAssistantScrollOffset = (1 - deckAssistantScroll.verticalNormalizedPosition) * range;
            deckAssistantFollowLatest = range <= 1 || deckAssistantScroll.verticalNormalizedPosition <= .04f;
        }

        private void ClearDeckAssistantSurface()
        {
            RememberDeckAssistantScroll();
            if (deckAssistantDialog != null)
            {
                deckAssistantDialog.gameObject.SetActive(false);
                Destroy(deckAssistantDialog.gameObject);
            }
            if (deckAssistantPoolMask != null)
            {
                deckAssistantPoolMask.alpha = 1;
                deckAssistantPoolMask.interactable = true;
                deckAssistantPoolMask.blocksRaycasts = true;
            }
            deckAssistantDialog = null; deckAssistantInput = null; deckAssistantSend = deckAssistantUndoButton = null;
            deckAssistantScroll = null; deckAssistantActivity = null;
        }

        private void HideDeckAssistantPool()
        {
            if (editorCollectionHost == null) return;
            if (deckAssistantPoolMask == null || deckAssistantPoolMask.gameObject != editorCollectionHost.gameObject)
            {
                if (deckAssistantPoolMask != null)
                {
                    deckAssistantPoolMask.alpha = 1;
                    deckAssistantPoolMask.interactable = true;
                    deckAssistantPoolMask.blocksRaycasts = true;
                }
                // Keep this group for redraws: Unity defers component destruction
                // and rejects adding a second CanvasGroup in the same frame.
                deckAssistantPoolMask = editorCollectionHost.gameObject.AddComponent<CanvasGroup>();
            }
            deckAssistantPoolMask.alpha = 0;
            deckAssistantPoolMask.interactable = false;
            deckAssistantPoolMask.blocksRaycasts = false;
        }

        private void CollapseDeckAssistant()
        {
            if (!DeckAssistantVisible) return;
            bool selected = UnityEngine.EventSystems.EventSystem.current?.currentSelectedGameObject != null
                && UnityEngine.EventSystems.EventSystem.current.currentSelectedGameObject.transform.IsChildOf(deckAssistantDialog);
            ClearDeckAssistantSurface();
            if (selected && editorToolbarButtons.Count > 0 && editorToolbarButtons[0] != null)
                UnityEngine.EventSystems.EventSystem.current.SetSelectedGameObject(editorToolbarButtons[0].gameObject);
        }

        private static string LocalizeDeckAssistantStatus(string value)
        {
            int start = value.IndexOf('「'), end = start < 0 ? -1 : value.IndexOf('」', start + 1);
            if (end > start) value = value.Substring(0, start + 1) + FightText.Keep(value.Substring(start + 1, end - start - 1)) + value.Substring(end);
            return FightText.Get(value);
        }

        private void ShowDeckAssistantProfiles()
        {
            List<AiDuelistProfile> profiles;
            try { profiles = AiDuelistProfileStore.LoadAll(); }
            catch (AiConfigurationException error) { deckAssistantStatus = error.Message; deckAssistantStatusError = true; RenderDeckAssistant(); return; }
            float width = Mathf.Min(820, W - 48), height = Mathf.Min(680, H - 48), inner = width - 56;
            var box = ShowDialog("选择 AI 分身", width, height);
            FightUI.Button(box, "返回对话", width - 200, 82, 172, 44, OpenDeckAssistant);
            var list = FightUI.Scroll(box, 28, 142, inner, height - 170, profiles.Count * 98, out var scroll);
            for (int i = 0; i < profiles.Count; i++)
            {
                var profile = profiles[i];
                var row = FightUI.Button(list, "", 0, i * 98, inner - 18, 86, () =>
                {
                    if (deckAssistantProfileId != profile.Id)
                    {
                        deckAssistantHistory.Clear(); deckAssistantResults.Clear(); deckAssistantReply = null;
                        deckAssistantReplyTurn = null; deckAssistantBase = deckAssistantProposalContext = null; deckAssistantStatus = null;
                        deckAssistantScrollOffset = 0; deckAssistantFollowLatest = true; deckAssistantExpandedEdits.Clear();
                    }
                    deckAssistantProfileId = profile.Id; OpenDeckAssistant();
                });
                FightUI.FocusKey(row, "editor:ai:profile:" + profile.Id);
                DrawBattleProfileAvatar(row.transform, profile, 14, 14, 56);
                FightUI.RawText(row.transform, profile.Name, 88, 12, inner - 144, 32, 21, FightUI.Gold);
                FightUI.RawText(row.transform, profile.Config.Model, 88, 50, inner - 144, 26, 16, FightUI.Muted);
            }
            scroll.verticalNormalizedPosition = 1;
        }

        private void OpenDeckAssistantSettings()
        {
            string id = deckAssistantProfileId;
            Action open = () => { CloseDialog(); OpenAiProfileSettings(id, "editor"); };
            if (!EditorDirty) { open(); return; }
            var box = ShowDialog("当前卡组尚未保存", 640, 192);
            FightUI.Button(box, "取消", 28, 112, 160, 48, OpenDeckAssistant);
            var discard = FightUI.Button(box, "放弃修改", 208, 112, 160, 48, () => { DiscardEditor(); open(); });
            FightUI.StyleDestructiveButton(discard);
            FightUI.Button(box, "保存并继续", 388, 112, 224, 48, () => SaveEditorThen(open), true);
        }

        private async void AskDeckAssistant()
        {
            var view = clientEditorUI?.DeckView;
            if (DeckAssistantBusy || view == null || !view.deckLoaded || Runtime.UserInput.Draging
                || string.IsNullOrWhiteSpace(deckAssistantQuestion) || deckAssistantProfile == null) return;
            var cancel = new CancellationTokenSource();
            try
            {
                var config = deckAssistantProfile.Config.Clone(); config.Validate();
                var snapshot = view.FromObjectDeckToCodedDeck();
                var history = deckAssistantHistory.Select(turn => new DeckAssistantTurn
                {
                    Role = turn.Role,
                    Text = deckAssistantResults.TryGetValue(turn, out string result) ? result + "\n" + turn.Text : turn.Text
                }).ToArray();
                if (deckAssistantProposalContext != null)
                {
                    var proposal = deckAssistantProposalContext;
                    string cards = Newtonsoft.Json.JsonConvert.SerializeObject(new { main = proposal.Main, extra = proposal.Extra, side = proposal.Side });
                    history = history.Concat(new[] { new DeckAssistantTurn { Role = "assistant", Text = "Previous proposed deck (not applied): " + cards + "\n" } }).ToArray();
                }
                string question = deckAssistantQuestion.Trim(), name = view.GetDeckName();
                var banlist = Controllers.DeckEditor.Banlist;
                string language = MDPro3.Utility.Language.GetConfig();
                deckAssistantRequest = cancel; int version = ++deckAssistantVersion;
                deckAssistantStartedAt = Time.unscaledTime;
                deckAssistantReply = null; deckAssistantReplyTurn = null; deckAssistantBase = snapshot;
                deckAssistantStatus = null; deckAssistantStatusError = false; deckAssistantLastQuestion = question;
                deckAssistantHistory.Add(new DeckAssistantTurn { Role = "user", Text = question });
                deckAssistantQuestion = ""; RenderDeckAssistant(true, true);
                try
                {
                    var reply = await ResponsesDeckAssistant.AskAsync(config, name, snapshot, question, history, banlist, cancel.Token, language);
                    if (this == null || cancel.IsCancellationRequested || version != deckAssistantVersion || page != "editor") return;
                    deckAssistantReply = reply;
                    deckAssistantReplyTurn = new DeckAssistantTurn { Role = "assistant", Text = reply.Answer };
                    deckAssistantHistory.Add(deckAssistantReplyTurn);
                    deckAssistantStatus = reply.ValidationIssue; deckAssistantStatusError = reply.ValidationIssue != null;
                    if (reply.Proposal != null && DeckAssistantChanges(snapshot, reply.Proposal))
                    {
                        deckAssistantProposalContext = reply.Proposal; deckAssistantPendingApply = true;
                    }
                    else if (reply.Proposal != null)
                    {
                        deckAssistantStatus = "当前构筑已经符合这轮要求。";
                        deckAssistantResults[deckAssistantReplyTurn] = "Deck edit result: unchanged; the current deck was retained.";
                    }
                    else if (reply.ValidationIssue != null)
                        deckAssistantResults[deckAssistantReplyTurn] = "Deck edit result: not applied; local validation rejected the proposed construction.";
                    if (!DeckAssistantVisible) deckAssistantNotification = "分身已回复";
                }
                catch (OperationCanceledException) { }
                catch (Exception error)
                {
                    if (this != null && version == deckAssistantVersion)
                    {
                        if (string.IsNullOrWhiteSpace(deckAssistantQuestion)) deckAssistantQuestion = question;
                        deckAssistantStatus = error is AiRequestException || error is AiConfigurationException ? error.Message : "分身暂时无法完成分析，请重试。";
                        deckAssistantStatusError = true;
                        if (!DeckAssistantVisible) deckAssistantNotification = "分身已回复";
                    }
                }
                finally
                {
                    if (deckAssistantRequest == cancel) deckAssistantRequest = null;
                    if (this != null && version == deckAssistantVersion)
                    {
                        TryApplyDeckAssistant();
                        if (DeckAssistantVisible) RenderDeckAssistant();
                    }
                }
            }
            catch (AiConfigurationException error) { deckAssistantStatus = error.Message; deckAssistantStatusError = true; RenderDeckAssistant(); }
            finally { cancel.Dispose(); }
        }

        private static bool SameDeckAssistantCards(Deck first, Deck second) => first != null && second != null && !DeckAssistantChanges(first, second);
        private static bool DeckAssistantChanges(Deck first, Deck second) => !first.Main.OrderBy(code => code).SequenceEqual(second.Main.OrderBy(code => code))
            || !first.Extra.OrderBy(code => code).SequenceEqual(second.Extra.OrderBy(code => code))
            || !first.Side.OrderBy(code => code).SequenceEqual(second.Side.OrderBy(code => code));

        private void TryApplyDeckAssistant()
        {
            var view = clientEditorUI?.DeckView;
            if (!deckAssistantPendingApply || deckAssistantRequest != null || page != "editor" || view == null
                || !view.CanImportCardListsLive) return;
            deckAssistantPendingApply = false;
            var before = view.FromObjectDeckToCodedDeck();
            before.Pickup = before.Pickup?.ToList();
            if (!SameDeckAssistantCards(before, deckAssistantBase))
            {
                deckAssistantStatus = "你已调整当前构筑，分身保留了你的修改。可以让分身按现在的卡组重新调整。";
                deckAssistantStatusError = true;
                deckAssistantResults[deckAssistantReplyTurn] = "Deck edit result: not applied because the user changed the deck during the request. Use current_deck for the next edit.";
                return;
            }
            string issue = ResponsesDeckAssistant.ValidateProposal(deckAssistantReply.Proposal, Controllers.DeckEditor.Banlist);
            if (issue != null) { deckAssistantStatus = issue; deckAssistantStatusError = true; deckAssistantResults[deckAssistantReplyTurn] = "Deck edit result: not applied; current banlist validation failed."; return; }
            string name = view.GetDeckName(); bool dirty = view.GetDirty();
            if (!view.ImportCardListsLive(deckAssistantReply.Proposal))
            {
                deckAssistantStatus = "当前无法编辑卡组，请稍后重新调整。"; deckAssistantStatusError = true;
                deckAssistantResults[deckAssistantReplyTurn] = "Deck edit result: not applied because the editor could not import the cards."; return;
            }
            view.GetInputField().text = name; Controllers.DeckEditor.Deck = view.Deck;
            view.SetDirty(true);
            var edit = new DeckAssistantEdit { Before = before, After = deckAssistantReply.Proposal, UndoDirty = dirty,
                Turn = deckAssistantReplyTurn, Name = name, Number = ++deckAssistantEditNumber };
            deckAssistantEdits.Add(edit);
            deckAssistantResults[deckAssistantReplyTurn] = "Deck edit result: applied successfully to the current unsaved deck. Main=" + edit.After.Main.Count
                + ", extra=" + edit.After.Extra.Count + ", side=" + edit.After.Side.Count + ".";
            deckAssistantProposalContext = null; deckAssistantReply = null;
            deckAssistantStatus = null; deckAssistantStatusError = false;
            if (!DeckAssistantVisible) { deckAssistantNotification = "分身已修改"; ShowStatus("分身已修改卡组，打开对话查看改动或撤销。"); }
        }

        private void UndoDeckAssistant()
        {
            var view = clientEditorUI?.DeckView; var edit = DeckAssistantUndoEdit;
            if (view == null || !view.CanImportCardListsLive || DeckAssistantBusy || edit == null) return;
            var current = view.FromObjectDeckToCodedDeck();
            if (!SameDeckAssistantCards(current, edit.After))
            {
                deckAssistantStatus = "你已继续手动调整卡组，无法直接撤销这一步。"; deckAssistantStatusError = true; RenderDeckAssistant(); return;
            }
            string name = view.GetDeckName();
            bool dirty = edit.UndoDirty || name != edit.Name || current.Case != edit.Before.Case || current.Protector != edit.Before.Protector
                || current.Field != edit.Before.Field || current.Grave != edit.Before.Grave || current.Stand != edit.Before.Stand
                || current.Mate != edit.Before.Mate || !(current.Pickup ?? new List<int>()).SequenceEqual(edit.Before.Pickup ?? new List<int>());
            if (!view.ImportCardListsLive(edit.Before, dirty)) return;
            view.GetInputField().text = name; Controllers.DeckEditor.Deck = view.Deck;
            view.SetDirty(dirty);
            edit.Undone = true; deckAssistantReply = null; deckAssistantProposalContext = null;
            deckAssistantResults[edit.Turn] = "Deck edit result: this edit was undone by the user. Use current_deck for subsequent changes.";
            deckAssistantStatus = "已撤销上一步修改。"; deckAssistantStatusError = false;
            RenderDeckAssistant();
        }

        private void RetryDeckAssistantEdit()
        {
            if (DeckAssistantBusy) return;
            deckAssistantQuestion = FightText.Get("请按当前卡组重新完成上一轮调整：") + deckAssistantLastQuestion;
            AskDeckAssistant();
        }

        private void MarkDeckAssistantEditsSaved()
        {
            foreach (var edit in deckAssistantEdits.Where(edit => !edit.Undone)) edit.UndoDirty = true;
        }

        private void TickDeckAssistant()
        {
            var view = clientEditorUI?.DeckView;
            if (view == null) return;
            if (DeckAssistantInputFocused && !string.IsNullOrEmpty(UnityEngine.Input.compositionString))
                deckAssistantImeFrame = Time.frameCount;
            bool pending = deckAssistantPendingApply;
            TryApplyDeckAssistant();
            if (pending && !deckAssistantPendingApply && DeckAssistantVisible) RenderDeckAssistant();
            if (deckAssistantSend != null)
                deckAssistantSend.interactable = deckAssistantRequest != null || !DeckAssistantBusy && view.deckLoaded && deckAssistantProfile != null && !string.IsNullOrWhiteSpace(deckAssistantQuestion);
            if (deckAssistantUndoButton != null) deckAssistantUndoButton.interactable = !DeckAssistantBusy && view.CanImportCardListsLive && DeckAssistantUndoEdit != null;
            if (deckAssistantActivity != null)
            {
                string activity = deckAssistantRequest != null ? FightText.Get("正在思考") + " · " + Mathf.FloorToInt(Time.unscaledTime - deckAssistantStartedAt) + "s"
                    : deckAssistantPendingApply ? FightText.Get("正在更新卡组…") : FightText.Get("可以直接编辑卡组");
                deckAssistantActivity.text = activity; deckAssistantActivity.color = DeckAssistantBusy ? FightUI.Cyan : FightUI.Muted;
            }
            if (editorToolbarButtons.Count > 0 && editorToolbarButtons[0] != null)
            {
                var entry = editorToolbarButtons[0];
                entry.GetComponentInChildren<TextMeshProUGUI>().text = FightText.Get(DeckAssistantBusy ? "分身编辑中…" : deckAssistantNotification ?? "AI 分身");
                FightUI.Hint(entry.gameObject, deckAssistantNotification != null ? "打开对话查看分身的最新回复和修改" : "让 AI 分身直接编辑卡组，支持多轮对话");
            }
            if (deckAssistantInput != null && deckAssistantInput.ConsumeSendRequest())
                AskDeckAssistant();
        }
    }
}
