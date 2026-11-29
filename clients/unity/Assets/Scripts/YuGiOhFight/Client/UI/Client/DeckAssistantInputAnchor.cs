using TMPro;
using UnityEngine;
using UnityEngine.InputSystem;

namespace YuGiOhFight.Client.UI.Client
{
    internal sealed class DeckAssistantInputAnchor : MonoBehaviour
    {
        private TMP_InputField input;
        private bool updating;

        public void Bind(TMP_InputField value)
        {
            input = value;
        }

        private void OnEnable()
        {
            Canvas.willRenderCanvases += UpdateImePosition;
        }

        private void OnDisable()
        {
            Canvas.willRenderCanvases -= UpdateImePosition;
        }

        private void UpdateImePosition()
        {
            if (updating || input == null || !input.isActiveAndEnabled || !input.isFocused || input.readOnly) return;
            var text = input.textComponent;
            if (text == null || text.font == null || text.canvas == null) return;

            updating = true;
            try
            {
                // TMP updates its own IME anchor only while rebuilding a visible
                // caret. Read the laid-out text each render, including blink-off
                // frames, and retain its viewport scrolling in the transform.
                text.ForceMeshUpdate();
                Vector3 localPosition = GetCaretPosition(text);
                Vector3 worldPosition = text.rectTransform.TransformPoint(localPosition);
                var viewport = input.textViewport;
                if (viewport != null)
                {
                    Vector3 viewportPosition = viewport.InverseTransformPoint(worldPosition);
                    Rect bounds = viewport.rect;
                    viewportPosition.x = Mathf.Clamp(viewportPosition.x, bounds.xMin, bounds.xMax);
                    viewportPosition.y = Mathf.Clamp(viewportPosition.y, bounds.yMin, bounds.yMax);
                    worldPosition = viewport.TransformPoint(viewportPosition);
                }

                var canvas = text.canvas.rootCanvas;
                Camera camera = canvas.renderMode == RenderMode.ScreenSpaceOverlay ? null
                    : canvas.worldCamera != null ? canvas.worldCamera : Camera.main;
                Vector2 position = RectTransformUtility.WorldToScreenPoint(camera, worldPosition);
                // Both IME APIs use upper-left screen pixels. WorldToScreenPoint
                // already includes canvas scaling and the render resolution.
                position.y = Screen.height - position.y;
                if (float.IsNaN(position.x) || float.IsNaN(position.y)
                    || float.IsInfinity(position.x) || float.IsInfinity(position.y)) return;
                position.x = Mathf.Clamp(position.x, 0, Screen.width);
                position.y = Mathf.Clamp(position.y, 0, Screen.height);
                UnityEngine.Input.compositionCursorPos = position;
                Keyboard.current?.SetIMECursorPosition(position);
            }
            finally
            {
                updating = false;
            }
        }

        private Vector3 GetCaretPosition(TMP_Text text)
        {
            var info = text.textInfo;
            if (info.characterCount > 0 && info.lineCount > 0)
            {
                // The public caret getter already includes the live composition.
                // TMP appends a zero-width character to represent an empty line
                // and the insertion point at the end of the text.
                int caret = Mathf.Clamp(input.caretPosition, 0, info.characterCount - 1);
                int line = Mathf.Clamp(info.characterInfo[caret].lineNumber, 0, info.lineCount - 1);
                bool firstOnLine = caret == info.lineInfo[line].firstCharacterIndex;
                var character = info.characterInfo[firstOnLine || caret == 0 ? caret : caret - 1];
                float x = firstOnLine ? character.origin : character.xAdvance;
                float y = text.verticalAlignment == VerticalAlignmentOptions.Geometry
                    ? -(character.ascender - character.descender) / 2 : character.descender;
                return new Vector3(x, y, 0);
            }

            // The first focus can precede TMP's initial label geometry.
            Rect rect = text.rectTransform.rect;
            Vector4 margin = text.margin;
            var face = text.font.faceInfo;
            float scale = face.pointSize > 0 ? text.fontSize / face.pointSize * face.scale : 1;
            float height = Mathf.Max(1, (face.ascentLine - face.descentLine) * scale);
            float bottom = rect.yMin + margin.w;
            float top = rect.yMax - margin.y;
            float yPosition = text.verticalAlignment == VerticalAlignmentOptions.Middle ? (top + bottom - height) / 2
                : text.verticalAlignment == VerticalAlignmentOptions.Bottom ? bottom
                : text.verticalAlignment == VerticalAlignmentOptions.Geometry ? -height / 2 : top - height;
            return new Vector3(rect.xMin + margin.x, yPosition, 0);
        }
    }
}
