# SPDX-License-Identifier: Apache-2.0
"""Errors raised by the Taskwright Python SDK. Messages from the kernel are already masked (Threat Model T1)."""

from __future__ import annotations


class TaskwrightError(Exception):
    """Base class for every SDK error."""


class KernelError(TaskwrightError):
    """The kernel refused or failed a request. `code` is machine-readable (see the kernel protocol)."""

    def __init__(self, message: str, code: str = "ACTION_FAILED") -> None:
        super().__init__(message)
        self.code = code


class LocatorTimeoutError(KernelError):
    """No element matched the selector (or became actionable) in time."""


class StrictModeViolationError(KernelError):
    """The selector matched more than one element; narrow it or use `.nth(i)`."""


class ActionFailedError(KernelError):
    """The driver could not perform the action."""


class DriverUnavailableError(KernelError):
    """The driver a page or app needs is not loaded: add it to taskwright.config.json."""


class KernelNotFoundError(TaskwrightError):
    """No kernel to start: set TASKWRIGHT_KERNEL, install a wheel that bundles one, or put `taskwright` on PATH."""


class InputValidationError(TaskwrightError):
    """The flow's input does not match its schema; nothing was journaled."""


class InputMismatchError(TaskwrightError):
    """A run was resumed with a different input from the one it started with."""


class PostConditionError(TaskwrightError):
    """A step's post-condition was false after the step ran: the step is not journaled as done."""

    def __init__(self, step: str) -> None:
        super().__init__(f'postCondition of step "{step}" is false after the step ran')
        self.step = step


class LlmUnavailableError(KernelError):
    """An AI step needs a model provider, and the project configures none (see the AI steps guide)."""


class ModelCallBudgetError(KernelError):
    """The run has made as many model calls as its ``modelCallBudget`` allows; the step did not call the model."""


class AiOutputError(TaskwrightError):
    """The model's answer does not match the step's schema. The call is still counted."""

    def __init__(self, step: str, issues: list[str]) -> None:
        super().__init__(f'the model\'s answer for step "{step}" does not match the schema: {"; ".join(issues)}')
        self.step = step
        self.issues = issues


class LowConfidenceError(TaskwrightError):
    """The model's confidence is below the step's ``min_confidence``."""

    def __init__(self, step: str, confidence: float, min_confidence: float) -> None:
        super().__init__(
            f'the model\'s confidence for step "{step}" is {confidence}, below the minimum of {min_confidence}'
        )
        self.step = step
        self.confidence = confidence
        self.min_confidence = min_confidence


_BY_CODE: dict[str, type[KernelError]] = {
    "LOCATOR_TIMEOUT": LocatorTimeoutError,
    "STRICT_MODE_VIOLATION": StrictModeViolationError,
    "ACTION_FAILED": ActionFailedError,
    "DRIVER_UNAVAILABLE": DriverUnavailableError,
    "LLM_UNAVAILABLE": LlmUnavailableError,
    "MODEL_CALL_BUDGET": ModelCallBudgetError,
}


def kernel_error(message: str, code: str | None) -> KernelError:
    """The SDK error for a kernel error code."""
    cls = _BY_CODE.get(code or "", KernelError)
    return cls(message, code or "ACTION_FAILED")
