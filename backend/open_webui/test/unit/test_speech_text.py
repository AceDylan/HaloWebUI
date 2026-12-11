import pytest

from open_webui.utils.speech_text import strip_non_spoken


@pytest.mark.parametrize(
    ("source", "expected"),
    [
        ('<details type="reasoning" done="true">想</details>\n答', "答"),
        (
            """<details done='true' duration="3" type='reasoning'>想</details>\n答""",
            "答",
        ),
        ("<details type=reasoning>前<details>内</details>后</details>\n答", "答"),
        ('答\n<details type="reasoning" done="false">想', "答"),
        (
            "\n".join(
                f"<details type={kind}>想</details>"
                for kind in ["tool_calls", "code_interpreter", "warning", "error"]
            )
            + "\n答",
            "答",
        ),
        ("<THINKING>想</THINKING>答", "答"),
        ("<think>想", ""),
        ("想</think>答", "答"),
        (
            "DeepSeek 用 `<think>` 标签包住思考。后面还有一句。",
            "DeepSeek 用 `<think>` 标签包住思考。后面还有一句。",
        ),
        (
            "<details><summary>更多</summary>内容</details>",
            "<details><summary>更多</summary>内容</details>",
        ),
        ("<think>想</think>\n<tool_calls data='1'/>", ""),
        (
            "<|begin_of_thought|>想<|end_of_thought|><|begin_of_solution|>答<|end_of_solution|>",
            "答",
        ),
        ("前<reason>想</reason>后<!--信息-->。", "前后。"),
        (
            "提到 <think> 这个标签。\n<details type=tool_calls>私密</details>\n答",
            "提到 <think> 这个标签。\n\n答",
        ),
        (
            "```xml\n<details type=reasoning>样例</details>\n```\n答",
            "```xml\n<details type=reasoning>样例</details>\n```\n答",
        ),
        (
            '<details title="type=reasoning">公开</details>',
            '<details title="type=reasoning">公开</details>',
        ),
    ],
)
def test_strip_blocks(source, expected):
    assert strip_non_spoken(source).strip() == expected


@pytest.mark.parametrize(
    ("hidden", "answer"),
    [
        ("> a ` b", "可以用 `npm i` 安装。"),
        ("> 看 <!-- 注释", "这是答案。"),
        ("> ```js", "请运行示例。\n```js\nrun()\n```"),
        ("> 示例 </details>\n> 仍是思考", "这是答案。"),
        ("> 示例 <details>\n<details>内层</details>仍是思考", "这是答案。"),
        ("<!-- 未闭合", "这是答案。"),
        ("<!-- 示例 </details> -->仍是思考", "这是答案。"),
        ("```xml\n</details>\n```\n仍是思考", "这是答案。"),
        ("```html\n<!--\n```", "示例结束符是 `-->`。"),
    ],
)
def test_hidden_details_do_not_consume_answer(hidden, answer):
    source = f'<details type="reasoning" done="true">\n{hidden}\n</details>\n{answer}'
    assert strip_non_spoken(source) == "\n" + answer


def test_plain_text_preserves_exact_cache_input():
    assert strip_non_spoken("  普通正文\n") == "  普通正文\n"
