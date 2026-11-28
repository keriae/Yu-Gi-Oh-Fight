"""Durable display feedback, separate from the deterministic rule interpreter."""


def augment_duel_log(state, history):
    """Merge one viewer's native log with public chain feedback once per event.

    The room persists history alongside its replay. It never enters the native
    journal or state checksum, so adding display text cannot invalidate an
    existing game checkpoint. Only CHAINING's publicly revealed card supplies
    a name; confirmations and private hands are not consulted.
    """
    native_log = list(state.get('log', ()))
    previous = history.get('native_log', ())
    overlap = min(len(previous), len(native_log))
    while overlap and list(previous[-overlap:]) != native_log[:overlap]:
        overlap -= 1
    log = list(history.get('log', ())) + native_log[overlap:]
    chains = history.setdefault('chains', {})
    cursor = history.get('event_seq', 0)
    for event in state.get('events', ()):
        event_id = event.get('id', 0)
        if event_id <= cursor:
            continue
        cursor = event_id
        number = str(event.get('number', ''))
        kind = event.get('type')
        if kind == 'chain':
            card = event.get('card') or {}
            chains[number] = card.get('name') if card.get('code') else None
        elif kind == 'chain_negated':
            name = chains.get(number)
            # The public protocol intentionally represents both activation
            # and effect negation alike. Do not infer a more specific reason.
            log.append(f'连锁 {number} · ' + ('「' + name + '」' if name else '') + '已被无效')
        elif kind == 'chain_solved':
            chains.pop(number, None)
        elif kind == 'chain_end':
            chains.clear()
    history.update(native_log=native_log, log=log[-150:], event_seq=cursor)
    state['log'] = list(history['log'])
